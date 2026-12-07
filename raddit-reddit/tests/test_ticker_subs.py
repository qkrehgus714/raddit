"""종목 전용 서브레딧 — 일반 서브레딧에 제목 글이 없는 티커(IONQ·GME)의 근거 게시물.

배경(2026-12-07 실측): WSB 의 GME 제목 글은 전부 운영진이 지운 글이고 IONQ 제목 글은
없다. 실제 글은 r/IonQ·r/GME·r/Superstonk 에 있는데 수집 대상 6곳에 없었다.
"""
import collector
import reddit
import store
from tests.test_collector import FakeAPI, NOW, DAY, _raw, _nosleep, _db


class CaseInsensitiveAPI(FakeAPI):
    """Arctic Shift 처럼 subreddit 인자를 대소문자 구분 없이 받는다."""

    def __call__(self, subreddit, after, before, limit):
        key = next((k for k in self.posts if k.lower() == subreddit.lower()), subreddit)
        return super().__call__(key, after, before, limit)


def _ionq_sub(n=30):
    titles = ["IONQ to the moon", "IonQ earnings", "$IONQ calls", "quantum news", "IONQ DD"]
    return [_raw(f"q{i}", NOW - i * 3600, sub="IonQ", title=titles[i % len(titles)])
            for i in range(n)]


def test_rpc_query_records_wanted_ticker(tmp_path):
    s = _db(tmp_path)
    s.want("ionq", now=NOW)
    s.want("IONQ", now=NOW + 5)
    s.want("$$bad", now=NOW)
    assert s.wanted(since=NOW - DAY, limit=10) == ["IONQ"]


def test_wanted_ticker_subreddit_is_collected_and_returned(tmp_path):
    s = _db(tmp_path)
    s.want("IONQ", now=NOW - 60)
    api = CaseInsensitiveAPI({"IonQ": _ionq_sub()})
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW, sleep=_nosleep)
    posts = s.query("IONQ", limit=50, now=NOW)
    # 전용 서브레딧 글은 제목에 티커가 없어도 그 종목 글이다
    assert len(posts) == 30
    assert {p["subreddit"] for p in posts} == {"IonQ"}
    assert posts[0]["ts"] == NOW


def test_unrelated_ticker_named_subreddit_is_rejected(tmp_path):
    # r/CAT 같은 일반 단어 서브레딧: 제목에 대문자 티커가 거의 없으면 연결하지 않는다
    s = _db(tmp_path)
    s.want("CAT", now=NOW - 60)
    cats = [_raw(f"c{i}", NOW - i * 600, sub="CAT", title=f"my cat number {i}") for i in range(40)]
    api = CaseInsensitiveAPI({"CAT": cats})
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW, sleep=_nosleep)
    assert s.query("CAT", limit=50, now=NOW) == []
    assert s.count() == 0


def test_alias_subreddit_for_gme(tmp_path):
    s = _db(tmp_path)
    s.want("GME", now=NOW - 60)
    sup = [_raw(f"s{i}", NOW - i * 600, sub="Superstonk", title="DRS update") for i in range(5)]
    api = CaseInsensitiveAPI({"Superstonk": sup})
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW, sleep=_nosleep)
    assert len(s.query("GME", limit=50, now=NOW)) == 5


def test_rejected_subreddit_is_not_reprobed_every_cycle(tmp_path):
    s = _db(tmp_path)
    s.want("ZZZQ", now=NOW - 60)
    api = CaseInsensitiveAPI({})
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW, sleep=_nosleep)
    probes = [c for c in api.calls if c[0].lower().startswith("zzzq")]
    assert probes  # 처음엔 찾아본다
    api.calls.clear()
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW + 600, sleep=_nosleep)
    assert not [c for c in api.calls if c[0].lower().startswith("zzzq")]
    api.calls.clear()
    s.want("ZZZQ", now=NOW + 8 * DAY - 60)
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW + 8 * DAY, sleep=_nosleep)
    assert [c for c in api.calls if c[0].lower().startswith("zzzq")]  # 7일 뒤 재확인


def test_linked_subreddit_is_collected_incrementally(tmp_path):
    s = _db(tmp_path)
    s.want("IONQ", now=NOW - 60)
    api = CaseInsensitiveAPI({"IonQ": _ionq_sub()})
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW, sleep=_nosleep)
    api.calls.clear()
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW + 600, overlap=3600,
                           sleep=_nosleep)
    ionq_calls = [c for c in api.calls if c[0].lower() == "ionq"]
    assert ionq_calls and ionq_calls[0][1] == NOW - 3600


def test_ticker_subreddit_backfill_is_bounded(tmp_path):
    s = _db(tmp_path)
    s.want("GME", now=NOW - 60)
    big = [_raw(f"g{i}", NOW - i * 60, sub="GME", title="GME daily") for i in range(2000)]
    api = CaseInsensitiveAPI({"GME": big})
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW, page_limit=100,
                           ticker_max_pages=5, sleep=_nosleep)
    assert len([c for c in api.calls if c[0].lower() == "gme"]) == 5


def test_stale_wanted_tickers_are_skipped(tmp_path):
    s = _db(tmp_path)
    s.want("IONQ", now=NOW - 10 * DAY)
    api = CaseInsensitiveAPI({"IonQ": _ionq_sub()})
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW, sleep=_nosleep)
    assert not [c for c in api.calls if c[0].lower() == "ionq"]


def test_base_subreddit_is_not_duplicated_as_ticker_sub(tmp_path):
    s = _db(tmp_path)
    s.want("STOCKS", now=NOW - 60)
    api = CaseInsensitiveAPI({})
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW, sleep=_nosleep)
    assert [c[0] for c in api.calls].count("stocks") == 1


def test_probe_failure_backs_off_and_does_not_mark_cycle_failed(tmp_path):
    # 없는 서브레딧은 Arctic Shift 가 422(Timeout)를 반복하기도 한다(12-07 실측)
    s = _db(tmp_path)
    s.want("ZZZQ", now=NOW - 60)
    api = CaseInsensitiveAPI({}, fail_subs={"ZZZQ", "ZZZQ_Stock"})
    result = collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW, sleep=_nosleep)
    assert result["errors"] == []
    assert sorted(result["ticker_errors"]) == ["ZZZQ", "ZZZQ_Stock"]
    assert s.get_meta("last_success") == str(NOW)
    api.calls.clear()
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW + 600, sleep=_nosleep)
    assert not [c for c in api.calls if c[0].startswith("ZZZQ")]  # 하루 동안 쉰다
    api.calls.clear()
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW + DAY + 60, sleep=_nosleep)
    assert [c for c in api.calls if c[0].startswith("ZZZQ")]


def test_rate_limit_on_ticker_sub_still_stops_cycle(tmp_path):
    s = _db(tmp_path)
    s.want("IONQ", now=NOW - 60)

    def api(subreddit, after, before, limit):
        if subreddit.lower().startswith("ionq"):
            raise reddit.RateLimited(5)
        return {"data": []}

    result = collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW, sleep=_nosleep)
    assert result["rate_limited"] is True


# --- CodeRabbit 리뷰 반영 (#136) ---

def test_common_word_tickers_are_not_linked_by_name(tmp_path):
    # r/AI 같은 일반 약어 서브레딧은 제목에 'AI'가 많아도 종목 서브레딧이 아니다
    s = _db(tmp_path)
    s.want("AI", now=NOW - 60)
    s.want("OPEN", now=NOW - 60)
    api = CaseInsensitiveAPI({
        "AI": [_raw(f"a{i}", NOW - i * 60, sub="AI", title="AI model news") for i in range(30)],
        "OPEN": [_raw(f"o{i}", NOW - i * 60, sub="OPEN", title="OPEN source") for i in range(30)],
    })
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW, sleep=_nosleep)
    assert not [c for c in api.calls if c[0].lower() in {"ai", "ai_stock", "open", "open_stock"}]
    assert s.linked_subs("AI") == [] and s.linked_subs("OPEN") == []


def test_dotted_ticker_is_recorded_but_only_aliases_probed(tmp_path):
    s = _db(tmp_path)
    s.want("BRK.B", now=NOW - 60)
    assert s.wanted(since=NOW - DAY, limit=10) == ["BRK.B"]
    api = CaseInsensitiveAPI({})
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW, sleep=_nosleep)
    assert not [c for c in api.calls if "." in c[0]]


def test_wanted_limit_rotates_so_older_tickers_are_not_starved(tmp_path):
    s = _db(tmp_path)
    s.want("IONQ", now=NOW - 3600)
    for i in range(3):
        s.want(f"ZZ{i}A", now=NOW - 60 + i)
    api = CaseInsensitiveAPI({"IonQ": _ionq_sub()})
    # 주기당 2개만 처리해도 몇 주기 안에 IONQ 차례가 온다
    for k in range(3):
        collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW + k * 600, wanted_limit=2,
                               sleep=_nosleep)
    assert s.linked_subs("IONQ") == ["IonQ"]



def test_wanted_picks_older_unprocessed_first_under_sustained_inflow(tmp_path):
    s = _db(tmp_path)
    s.want("IONQ", now=NOW - 3600)
    # 매 주기 상한(2)보다 많은 새 티커가 들어와도 먼저 요청된 IONQ가 굶지 않는다
    for k in range(3):
        for i in range(3):
            s.want(f"N{k}{i}A", now=NOW + k * 600 + i)
        picked = s.wanted(since=NOW - 7 * 86400, limit=2)
        if "IONQ" in picked:
            break
        s.mark_processed(picked, now=NOW + k * 600 + 10)
    assert "IONQ" in picked and k == 0

def test_backfill_not_marked_done_when_last_capped_page_fails(tmp_path):
    s = _db(tmp_path)
    posts = [_raw(f"p{i}", NOW - i * 60) for i in range(1000)]
    api = FakeAPI({"stocks": posts})
    calls = {"n": 0}

    def flaky(subreddit, after, before, limit):
        calls["n"] += 1
        if calls["n"] == 3:  # 상한(3페이지)의 마지막 요청 실패
            raise reddit.ArchiveError("끊김")
        return api(subreddit, after, before, limit)

    collector.collect_once(s, ["stocks"], fetch_page=flaky, now=NOW, max_pages=3, sleep=_nosleep)
    assert s.get_meta("backfilled:stocks") is None  # 다음 주기에 백필을 다시 한다
    collector.collect_once(s, ["stocks"], fetch_page=api, now=NOW + 600, max_pages=3, sleep=_nosleep)
    assert s.get_meta("backfilled:stocks") is not None
