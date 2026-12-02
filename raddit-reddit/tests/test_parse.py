"""Arctic Shift 응답 → 저장용 dict 파싱과 removed/deleted 필터."""
import reddit


def _raw(**kw):
    base = {
        "id": "abc123",
        "title": "GME to the moon",
        "subreddit": "wallstreetbets",
        "created_utc": 1796174853,
        "permalink": "/r/wallstreetbets/comments/abc123/gme_to_the_moon/",
        "selftext": "hello",
        "author": "someone",
        "removed_by_category": None,
        "url": "https://i.redd.it/image.png",
    }
    base.update(kw)
    return base


def test_parse_maps_fields_and_uses_permalink_not_external_url():
    [p] = reddit.parse_posts({"data": [_raw()]})
    assert p == {
        "id": "abc123",
        "title": "GME to the moon",
        "subreddit": "wallstreetbets",
        "created_utc": 1796174853,
        "url": "https://www.reddit.com/r/wallstreetbets/comments/abc123/gme_to_the_moon/",
    }


def test_parse_builds_url_from_id_when_permalink_missing():
    [p] = reddit.parse_posts({"data": [_raw(permalink=None)]})
    assert p["url"] == "https://www.reddit.com/r/wallstreetbets/comments/abc123/"


def test_parse_excludes_removed_and_deleted_posts():
    data = {
        "data": [
            _raw(id="a1", selftext="[removed]"),
            _raw(id="a2", selftext="[deleted]"),
            _raw(id="a3", removed_by_category="moderator", selftext=""),
            _raw(id="a4", author="[deleted]", selftext=""),
            _raw(id="a5", title="[deleted by user]"),
            _raw(id="ok"),
        ]
    }
    assert [p["id"] for p in reddit.parse_posts(data)] == ["ok"]


def test_removed_ids_lists_only_removed_items():
    data = {"data": [_raw(id="a1", selftext="[removed]"), _raw(id="ok")]}
    assert reddit.removed_ids(data) == ["a1"]


def test_parse_skips_malformed_items():
    data = {"data": [{"id": "x"}, None, _raw(id="ok"), _raw(id="t", created_utc="nope")]}
    assert [p["id"] for p in reddit.parse_posts(data)] == ["ok"]


def test_parse_handles_null_data():
    assert reddit.parse_posts({"data": None}) == []
