import xparse as X


def raw(**kw):
    base = {
        "statusHref": "/trader_joe/status/1866000000000000001",
        "datetime": "2026-12-04T01:02:03.000Z",
        "userNameText": "Trader Joe\n@trader_joe\n·\n5m",
        "text": "Loading $NVDA and $amd here, $5 calls on $BRK.B. Also $nvda again",
        "groupLabel": "12 replies, 34 reposts, 1,234 likes, 5 bookmarks, 9876 views",
        "likeLabel": "1234 Likes. Like",
        "retweetLabel": "34 reposts. Repost",
        "socialContext": None,
    }
    base.update(kw)
    return base


def test_normalize_full():
    n = X.normalize(raw())
    assert n == {
        "id": "1866000000000000001",
        "created_at": 1796346123,
        "handle": "trader_joe",
        "text": raw()["text"],
        "cashtags": ["NVDA", "AMD", "BRK.B"],
        "likes": 1234,
        "reposts": 34,
    }


def test_normalize_skips_ads_and_bad_time():
    assert X.normalize(raw(statusHref=None)) is None
    assert X.normalize(raw(statusHref="/i/web/whatever")) is None
    assert X.normalize(raw(datetime=None)) is None
    assert X.normalize(raw(datetime="yesterday")) is None


def test_normalize_repost_uses_original_author_from_link():
    n = X.normalize(raw(statusHref="/orig_author/status/42", socialContext="someone reposted"))
    assert n["handle"] == "orig_author" and n["id"] == "42"


def test_status_link_with_photo_suffix():
    assert X.normalize(raw(statusHref="/a/status/77/photo/1"))["id"] == "77"


def test_counts_group_label_omits_zero_items():
    assert X.parse_counts("3 replies, 10 likes, 200 views", None, None) == (10, 0)
    assert X.parse_counts("1 reply, 1 repost, 1 like", None, None) == (1, 1)


def test_counts_fallback_to_buttons_and_abbreviations():
    assert X.parse_counts(None, "1.2K Likes. Like", "3M reposts. Repost") == (1200, 3_000_000)
    assert X.parse_counts("", "Like", "Repost") == (None, None)
    assert X.parse_counts(None, None, None) == (None, None)


def test_parse_count():
    assert X.parse_count("1,234") == 1234
    assert X.parse_count("12.5K") == 12500
    assert X.parse_count("x") is None
    assert X.parse_count(None) is None


def test_cashtags_edges():
    assert X.extract_cashtags("$5 and $10.50 and US$GME a$b") == []
    assert X.extract_cashtags("($tsla) $TSLA!") == ["TSLA"]
    assert X.extract_cashtags("$TOOLONGX") == []
    assert X.extract_cashtags("") == []


def test_classify():
    c = X.classify
    assert c("https://x.com/search?q=%24NVDA&f=live", "whatever", 5) == X.OK
    assert c("https://x.com/i/flow/login?redirect_after_login=%2Fsearch", "", 0) == X.LOGIN_REQUIRED
    assert c("https://x.com/search?q=x", "Sign in to X\nPhone, email, or username", 0) == X.LOGIN_REQUIRED
    # 2026-12-04 비로그인 실측 화면
    assert c("https://x.com/i/jf/onboarding/web?redirect_after_login=%2Fsearch&mode=login",
             "See what's happening  Select an option below:  Continue with phone", 0) == X.LOGIN_REQUIRED
    assert c("https://x.com/search?q=x", "Select an option below: Continue with phone  Email or username",
             0) == X.LOGIN_REQUIRED
    assert c("https://x.com/search?q=x", "Rate limit exceeded", 0) == X.RATE_LIMITED
    assert c("https://x.com/account/access", "", 0) == X.LOCKED
    assert c("https://x.com/search?q=x", "Your account is locked.", 0) == X.LOCKED
    assert c("https://x.com/search?q=x", "$GME unusual activity in options, verify your identity lol", 3) == X.OK
    assert c("https://x.com/search?q=x", "No results for \"$ZZZZ\"", 0) == X.EMPTY
    assert c("https://x.com/search?q=x", "Something went wrong. Try reloading.", 0) == X.ERROR
    assert c("https://x.com/search?q=x", "", 0) == X.UNKNOWN
    # 글이 보이면 본문의 'sign in' 류 문구는 무시
    assert c("https://x.com/search?q=x", "Sign in to X", 4) == X.OK


# 2026-12-04 로그인 상태 실측 DOM 에서 뽑은 원시 값(핸들은 익명화, textContent 기준)
REAL_ONLY_VIEWS = {
    "statusHref": "/user_a/status/2128862506718277862", "datetime": "2026-12-04T14:42:28.000Z",
    "userNameText": "A\n@user_a\n\u00b7\n2m",
    "text": "$SCPX $TSLA \n\nSpaceX fell 2.2% after Tesla's chairman said the companies had not reached a merger agreement.",
    "groupLabel": "179 views", "likeLabel": "0 Likes. Like", "retweetLabel": "0 reposts. Repost",
    "socialContext": None,
}
REAL_EMPTY_GROUP = {
    "statusHref": "/user_b/status/2128863041492304178", "datetime": "2026-12-04T14:44:36.000Z",
    "userNameText": "B\n@user_b\n\u00b7\n11s",
    "text": "#BTC $100K #DYOR .. \n\n$LUNC $SOL $WIF $IOST $UNI $TSLA $NVDA $BNB $SOON",
    "groupLabel": "", "likeLabel": "2 Likes. Like", "retweetLabel": "0 reposts. Repost",
    "socialContext": None,
}


def test_real_dom_samples():
    a = X.normalize(REAL_ONLY_VIEWS)
    assert (a["id"], a["handle"], a["likes"], a["reposts"]) == ("2128862506718277862", "user_a", 0, 0)
    assert a["cashtags"] == ["SCPX", "TSLA"]
    b = X.normalize(REAL_EMPTY_GROUP)
    assert (b["likes"], b["reposts"]) == (2, 0)  # 빈 그룹 라벨 → 버튼 라벨로 폴백
    assert b["cashtags"] == ["LUNC", "SOL", "WIF", "IOST", "UNI", "TSLA", "NVDA", "BNB", "SOON"]
