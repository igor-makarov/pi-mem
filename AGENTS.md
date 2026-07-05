# Project Guidelines

This repository is a TypeScript pi extension package.

## Structure

- `package.json` declares the pi extension under `pi.extensions` and CLI commands under `bin`.
- `src/index.ts` is the pi extension adapter.
- `src/memory.ts` contains shared memory storage logic.
- `src/cli/*.ts` contains CLI implementations; `bin/*.ts` are executable entrypoints.

## Commands

Run these before handing off changes:

- `npm run format:write`
- `npm run typecheck`

Escalate for running any of these:

- `npm install *`

## Dependencies

- Keep pi core packages in `peerDependencies` when they are runtime imports for the package.
