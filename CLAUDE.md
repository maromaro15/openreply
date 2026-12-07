@AGENTS.md

# Local copy

At the start of every new task: check if the local copy (port 3917) is behind GitHub feature/messenger. If yes, update it first (pull, npm install, local migration on the local database only), then start the task. Never touch production for this.

Every time the local copy is updated, finish with these steps, in this order:

1. Keep a copy of the old build (`.next`) before building.
2. Run `npm run build`, and leave the old server running during the build.
3. Restart the app and the worker with `~/.local/openreply/start.sh app` (it keeps the same tunnel URL and leaves `.env` unchanged).
4. Hide the `Token:` line the script prints. Never show it.
5. Check: `/login` returns 200 locally and through the tunnel, and the worker wrote "Started".
6. If the build fails, put the old build back from the copy made in step 1, do not restart, and tell me.

# Commit and push

After every successful piece of work, commit and push on your own, without asking, on work branches only (like feature/messenger). For a push or a merge to main, always ask first. Never commit `.env` or tokens.

# Before a new feature

قبل أي ميزة جديدة، دوّر في الكود على واش كاين من قبل يدير نفس الخدمة. ابني عليه ولا بدّلو، وما تزيدش بلاصة ثانية لنفس الحاجة. وإذا لقيت تكرار، قولهولي قبل ما تبني.
