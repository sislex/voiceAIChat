---
title: http-turn-admission
date: 2027-01-01
machine: 192-168-1-5
author: sislex
---

# HTTP turn admission

Core now confirms immediate HTTP turns before dispatch and exposes preparation to GET and cancellation. The dispatcher previously ran before model and machine validation. A confirmed receipt alone cannot establish that work is still queued after restart.

Updated the HTTP turn admission section of server-internals through its SISL-1140 fragment.
