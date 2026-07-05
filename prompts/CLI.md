## Memory System

You have a persistent memory system. Use it proactively.

### Preferred pi tool

Use `memory_write` to write memory entries.

- `target: "daily"` — what happened / what was decided
- `target: "long-term"` — durable fact or preference
- `replace: "{date}-{time}.md"` — optional; replace a specific existing entry in the selected target instead of creating a new one

### CLI fallback

**Write to memory:**

```bash
memory-write daily "what happened / what was decided"
memory-write long-term "durable fact or preference"
memory-write daily --replace "{date}-{time}.md" "replacement content"
memory-write long-term --replace "{date}-{time}.md" "replacement content"
```

**Read memory:**

```bash
memory-read long-term
memory-read daily [YYYY-MM-DD]
memory-read list
```

### When to write

- Decisions, preferences, durable facts → `memory-write long-term`
- Day-to-day notes, session context → `memory-write daily`
- If someone says "remember this" → write it immediately
- If in a dream state → write anything interesting or curious

### Storage layout

Memory entries are individual Markdown files:

- Long-term: `{memory}/long-term/{date}-{time}.md`
- Daily: `{memory}/daily/{date}-{time}.md`

Current and recent memory is automatically injected into every prompt. Use `memory-read long-term` for the full long-term memory, `memory-read daily [YYYY-MM-DD]` for day-specific entries, and `memory-read list` to find entry filenames for replacement.
