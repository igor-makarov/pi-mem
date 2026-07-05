# Project Guidelines

This repository is a TypeScript pi extension package.

## Structure

- `package.json` declares the extension under `pi.extensions`.

## Commands

Run these before handing off changes:

- `npm run format:write`
- `npm run typecheck`

Escalate for running any of these:

- `npm install *`

## Dependencies

- Keep pi core packages in `peerDependencies` when they are runtime imports for the package.
