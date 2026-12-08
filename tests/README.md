# Tests

Tests live outside `src/` so the Web Preview environment never loads Vitest globals
(which caused the `expect is not defined` runtime error).

Add new tests here as `*.test.ts` / `*.test.tsx` and run them with `npm test`.