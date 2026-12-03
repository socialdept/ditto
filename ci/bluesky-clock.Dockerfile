# The Bluesky PDS with libfaketime, so ditto can move its clock forward for scenarios that need time to pass. The
# offset is read from the file FAKETIME_TIMESTAMP_FILE names, on every call, and a missing file leaves the clock alone.
# Monotonic time is not faked, so timers keep running at the real pace.
ARG PDS_IMAGE=ghcr.io/bluesky-social/pds:0.4.600@sha256:56a265473c54e76aa69902f73a6ec6eb44d90b49a40526a725bcf69ec3e22f93
FROM ${PDS_IMAGE}
RUN apk add --no-cache libfaketime~0.9
ENV LD_PRELOAD=/usr/lib/faketime/libfaketime.so.1 FAKETIME_NO_CACHE=1 FAKETIME_DONT_FAKE_MONOTONIC=1
