import math

import pytest

from nao_core.commands.test.compare import normalize_formatted_number, round_float


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("52,123,123", 52123123.0),
        ("1,234.56", 1234.56),
        ("  9,999  ", 9999.0),
        ("-1,000", -1000.0),
        ("1.234.567,89", 1234567.89),
        ("1.234.567", 1234567.0),
        (52123123, 52123123),
        ("not a number", "not a number"),
        ("", ""),
    ],
)
def test_normalize_formatted_number(value, expected):
    assert normalize_formatted_number(value) == expected


@pytest.mark.parametrize(
    ("value", "decimals", "expected"),
    [
        (1.23456, 2, 1.23),
        (123.456, 2, 123.46),
        (0.3612, 2, 0.36),
        (0.0036, 2, 0.0036),
        (0.003649, 2, 0.0036),
        (-0.00012345, 3, -0.000123),
        (1.23e-301, 2, 1.23e-301),
        (0.0036, 0, 0.0),
        (2.5, 0, 2.0),
        (0.0, 2, 0.0),
        (7, 2, 7),
        ("0.0036", 2, "0.0036"),
    ],
)
def test_round_float_keeps_significant_digits_of_small_values(value, decimals, expected):
    assert round_float(value, decimals) == expected


def test_round_float_keeps_nan():
    assert math.isnan(round_float(float("nan"), 2))
