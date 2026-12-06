---
name: frameanno
description: Request human video feedback through FrameAnno and use returned frame annotations, images and masks to continue an AI video task. Use when the user wants video review or correction through FrameAnno.
---

Use the connected FrameAnno MCP tools for the review loop. If unavailable, direct the user to the plugin README to configure an API key; do not ask them to paste the key into chat.

For an existing review, use `list_sessions` to locate it or use the supplied `session_id`. For a new review, prefer `create_review_session_from_url` for a public video URL. Use `create_review_session` for a local video only when that tool is available; Remote MCP cannot access the agent's local files. Omit callback fields unless the user has provided a webhook receiver and secret.

Preserve `session_id` and display the returned `review_url` so the user can open it and annotate frames. Device push notifications supplement this link. Call `wait_for_review` once (default 600 seconds); the client's tool timeout should exceed this, usually 660 seconds. Do not automatically repeat waiting after cancellation or timeout. Tell the user the session is preserved and they can send the continuation prompt from the submission page to resume.

On submission or resumption, use `get_review_result(session_id)` and apply the comments and entity coordinates to the original task. Images and strict 0/255 masks are available through the returned signed URLs. Local MCP can optionally save results with `download_dir`; Remote MCP returns URLs only. If URLs have expired, request the result again. Describe changes based on the actual annotations and preserve unresolved review items.
