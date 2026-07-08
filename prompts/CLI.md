## Memory System

You have a persistent memory system. Use it proactively.

### Preferred pi tool

Use `memory_write` to write memory entries.

- `target: "daily"` — what happened / what was decided
- `target: "long-term"` — durable fact or preference
- `replace: "{timestamp}"` — optional; replace an existing entry

### When to write

- Decisions, preferences, durable facts → `memory_write long-term`
- Day-to-day notes, session context → `memory_write daily`
- If someone says "remember this" → write it immediately

### Storage layout

Long-term memory is a single Markdown file:

- Long-term: `{memory}/MEMORY.md` - timestamped sections
- Daily: `{memory}/daily/{date}-{time}.md`
- Backwards-compatible daily reads: `{memory}/daily/{date}.md` with timestamped sections

Use `memory-read long-term` for the full long-term memory, `memory-read daily [YYYY-MM-DD]` for day-specific entries, and `memory-read list` to find replace ids/filenames.
