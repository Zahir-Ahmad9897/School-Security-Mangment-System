"""Shared setup for the school engine tests."""
import os

# Other processes share this machine: keep CP-SAT to two threads in tests.
os.environ.setdefault("TIMETABLE_MAX_SOLVER_WORKERS", "2")


def pytest_configure(config):
    config.addinivalue_line("markers", "slow: a real solve of a mid-sized school (tens of seconds)")
