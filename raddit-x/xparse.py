"""X 검색 화면에서 뽑은 원시 값 → 저장용 dict 정규화, 화면 상태 판정.

브라우저 쪽(EXTRACT_JS)은 DOM에서 문자열만 긁어 오고, 해석은 전부 여기서 한다.
그래야 X의 마크업이 바뀌어도 단위 테스트로 해석 로직을 고정해 둘 수 있다.
"""
from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Optional

# 검색 결과 article 마다 원시 문자열을 뽑는다. 광고(시각 링크 없음)는 statusHref 가 null.
EXTRACT_JS = r"""
() => Array.from(document.querySelectorAll('article[data-testid="tweet"]')).map(a => {
  const t = a.querySelector('a[href*="/status/"] time');
  const link = t ? t.closest('a') : null;
  const userName = a.querySelector('[data-testid="User-Name"]');
  const text = a.querySelector('[data-testid="tweetText"]');
  const group = a.querySelector('[role="group"][aria-label]');
  const lab = (id) => { const b = a.querySelector(`[data-testid="${id}"]`); return b ? b.getAttribute('aria-label') : null; };
  return {
    statusHref: link ? link.getAttribute('href') : null,
    datetime: t ? t.getAttribute('datetime') : null,
    userNameText: userName ? userName.innerText : null,
    // innerText 는 캐시태그 링크 앞뒤에 줄바꿈을 끼워 넣는다(2026-12-04 실측). textContent 를 쓴다.
    text: text ? text.textContent : '',
    groupLabel: group ? group.getAttribute('aria-label') : null,
    likeLabel: lab('like') || lab('unlike'),
    retweetLabel: lab('retweet') || lab('unretweet'),
    socialContext: (a.querySelector('[data-testid="socialContext"]') || {}).innerText || null,
  };
})
"""

_STATUS_RE = re.compile(r"^/([A-Za-z0-9_]{1,15})/status/(\d+)")
_HANDLE_RE = re.compile(r"@([A-Za-z0-9_]{1,15})")
# 캐시태그: $ + 영문 1~6자(+ .A 같은 클래스 접미). 앞이 영숫자면 제외($5, a$b 등).
_CASHTAG_RE = re.compile(r"(?<![A-Za-z0-9_$])\$([A-Za-z]{1,6}(?:\.[A-Za-z]{1,2})?)(?![A-Za-z0-9_])")
_NUM_RE = r"([\d][\d,.]*\s*[KkMmBb]?)"


def parse_count(s: Optional[str]) -> Optional[int]:
    """'1,234' / '1.2K' / '3M' → 정수. 해석 불가면 None."""
    if s is None:
        return None
    s = s.strip().replace(",", "")
    m = re.fullmatch(r"(\d+(?:\.\d+)?)\s*([KkMmBb]?)", s)
    if not m:
        return None
    mult = {"": 1, "k": 1_000, "m": 1_000_000, "b": 1_000_000_000}[m.group(2).lower()]
    return int(round(float(m.group(1)) * mult))


def _count_in(label: Optional[str], words: tuple[str, ...]) -> Optional[int]:
    if not label:
        return None
    for w in words:
        m = re.search(_NUM_RE + r"\s+" + w + r"\b", label, re.IGNORECASE)
        if m:
            return parse_count(m.group(1))
    return None


def parse_counts(group_label: Optional[str], like_label: Optional[str],
                 retweet_label: Optional[str]) -> tuple[Optional[int], Optional[int]]:
    """(좋아요, 리포스트). 그룹 aria-label 우선, 없으면 버튼 aria-label.

    그룹 라벨에서 항목이 빠져 있으면 0 이다(X는 0인 항목을 생략한다).
    """
    likes = _count_in(group_label, ("likes", "like"))
    reposts = _count_in(group_label, ("reposts", "repost", "retweets", "retweet"))
    if group_label and re.search(r"\d", group_label):
        likes = 0 if likes is None else likes
        reposts = 0 if reposts is None else reposts
    if likes is None:
        likes = _count_in(like_label, ("likes", "like"))
    if reposts is None:
        reposts = _count_in(retweet_label, ("reposts", "repost", "retweets", "retweet"))
    return likes, reposts


def extract_cashtags(text: str) -> list[str]:
    """본문 캐시태그(대문자, 등장 순서, 중복 제거)."""
    seen: list[str] = []
    for m in _CASHTAG_RE.finditer(text or ""):
        t = m.group(1).upper()
        if t not in seen:
            seen.append(t)
    return seen


def _iso_to_epoch(s: str) -> Optional[int]:
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp())


def normalize(raw: dict) -> Optional[dict]:
    """EXTRACT_JS 한 항목 → 저장용 dict. 광고·형식 불일치는 None."""
    m = _STATUS_RE.match(raw.get("statusHref") or "")
    if not m:
        return None
    created = _iso_to_epoch(raw.get("datetime") or "")
    if created is None:
        return None
    handle = m.group(1)
    # 시각 링크의 경로가 원 글 작성자다. User-Name 블록과 다르면 블록 쪽을 믿지 않는다.
    text = raw.get("text") or ""
    likes, reposts = parse_counts(raw.get("groupLabel"), raw.get("likeLabel"), raw.get("retweetLabel"))
    return {
        "id": m.group(2),
        "created_at": created,
        "handle": handle,
        "text": text,
        "cashtags": extract_cashtags(text),
        "likes": likes,
        "reposts": reposts,
    }


# ---- 화면 상태 판정 -------------------------------------------------------

OK = "ok"
EMPTY = "empty"
LOGIN_REQUIRED = "login_required"
RATE_LIMITED = "rate_limited"
LOCKED = "locked"
ERROR = "error"
UNKNOWN = "unknown"

# 이 상태가 보이면 수집을 즉시 멈춘다.
STOP_STATES = {LOGIN_REQUIRED, RATE_LIMITED, LOCKED}

_LOCKED_PATHS = ("/account/access", "/account/suspended", "/i/flow/consent")
# 2026-12 실측: 비로그인 검색은 /i/jf/onboarding/web?...&mode=login 으로 보내진다.
_LOGIN_PATHS = ("/login", "/i/flow/login", "/i/flow/signup", "/i/jf/onboarding", "/i/jf/")
_LOCKED_TEXT = ("your account is locked", "your account is suspended", "account has been locked",
                "verify your identity", "unusual activity", "are you a robot", "complete the challenge")
_RATE_TEXT = ("rate limit exceeded", "you are rate limited", "try again later", "too many requests")
_LOGIN_TEXT = ("sign in to x", "log in to x", "sign in to twitter", "log in to twitter",
               "continue with phone", "email or username")
_ERROR_TEXT = ("something went wrong", "try reloading")
_EMPTY_TEXT = ("no results for",)


def classify(url: str, body_text: str, article_count: int) -> str:
    """현재 화면을 상태 하나로 판정한다. 글이 보이면 그 외 문구는 무시(오탐 방지)."""
    path = re.sub(r"^https?://[^/]+", "", url or "").lower()
    text = (body_text or "").lower()
    if any(path.startswith(p) for p in _LOCKED_PATHS):
        return LOCKED
    if any(path.startswith(p) for p in _LOGIN_PATHS):
        return LOGIN_REQUIRED
    if article_count > 0:
        return OK  # 글 본문에 'unusual activity' 등이 있어도 멈추지 않도록 문구 판정은 글이 없을 때만
    if any(s in text for s in _LOCKED_TEXT):
        return LOCKED
    if any(s in text for s in _RATE_TEXT):
        return RATE_LIMITED
    if any(s in text for s in _LOGIN_TEXT):
        return LOGIN_REQUIRED
    if any(s in text for s in _EMPTY_TEXT):
        return EMPTY
    if any(s in text for s in _ERROR_TEXT):
        return ERROR
    return UNKNOWN
