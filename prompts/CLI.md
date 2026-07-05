## Memory System

You have a persistent memory system. Use it proactively.

### Preferred pi tool

Use `memory_write` to write memory entries.

- `target: "daily"` — what happened / what was decided
- `target: "long-term"` — durable fact or preference
- `replace` — optional; replace an existing entry in the selected target instead of creating a new one. For long-term, use an entry id from `memory-read list` / `{memory}/MEMORY.md` (legacy timestamp filenames also work). For daily, use the daily entry filename.

### When to write

- Decisions, preferences, durable facts → `memory-write long-term`
- Day-to-day notes, session context → `memory-write daily`
- If someone says "remember this" → write it immediately
- If in a dream state → write anything interesting or curious

### Storage layout

Long-term memory is a single Markdown file:

- Long-term: `{memory}/MEMORY.md`

Long-term entries are appended as timestamped Markdown sections: a marker such as `<!-- 2026-07-05 09:30:41 -->`, followed by that entry's Markdown content.

Daily memory remains one Markdown file per entry:

- Daily: `{memory}/daily/{date}-{time}.md`
- Backwards-compatible daily reads: `{memory}/daily/{date}.md` is also injected when present.

Current and recent memory is automatically injected into every prompt. Use `memory-read long-term` for the full long-term memory, `memory-read daily [YYYY-MM-DD]` for day-specific entries, and `memory-read list` to find replace ids/filenames.
