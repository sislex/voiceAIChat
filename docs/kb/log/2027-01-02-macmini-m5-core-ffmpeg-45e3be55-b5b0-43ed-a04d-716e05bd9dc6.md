---
title: core-ffmpeg
date: 2027-01-02
machine: macmini-m5
author: voicechat-ci
---

# Core camera decoding

Reviewed 9c87c6913 against all nine affected topics. Both Core image builds
require FFmpeg with mov and matroska input support. When the executable
is missing, Core logs the error and keeps the recording attached.

Updated deploy, features/releases, machines, server-internals and
testing-operations. The Dockerfile change is confined to server-runtime.
It leaves CI execution, development preview and the speech runners unchanged.
