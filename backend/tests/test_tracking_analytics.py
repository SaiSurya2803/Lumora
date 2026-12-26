from __future__ import annotations

from app.routers.tracking import merge_segments


def test_video_segment_merging_ignores_scrubbing_gaps():
    merged, unique_sec = merge_segments([[0, 30], [20, 50], [120, 140], [140.5, 160]])
    assert merged == [[0.0, 50.0], [120.0, 160.0]]
    assert unique_sec == 90.0


def test_video_segment_merging_discards_invalid_intervals():
    merged, unique_sec = merge_segments([[50, 20], [-5, 10], [10, 10]])
    assert merged == []
    assert unique_sec == 0.0
