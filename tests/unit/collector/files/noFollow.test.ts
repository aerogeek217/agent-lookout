import { expect, test } from "vitest";

import { sameFile } from "@collector/files/noFollow";

const stats = (overrides: {
  file?: boolean;
  dev?: bigint;
  ino?: bigint;
  birthtimeNs?: bigint;
}) => ({
  isFile: () => overrides.file ?? true,
  dev: overrides.dev ?? 100n,
  ino: overrides.ino ?? 200n,
  birthtimeNs: overrides.birthtimeNs ?? 1_700_000_000_000_000_000n,
});

test("matches when the name and the open handle share dev and ino for an ordinary file", () => {
  expect(sameFile(stats({}), stats({}), "linux")).toBe(true);
  expect(sameFile(stats({}), stats({}), "darwin")).toBe(true);
  expect(sameFile(stats({}), stats({}), "win32")).toBe(true);
});

test("rejects a name that is not an ordinary file", () => {
  expect(sameFile(stats({ file: false }), stats({}), "win32")).toBe(false);
});

test("rejects when ino differs", () => {
  expect(sameFile(stats({ ino: 200n }), stats({ ino: 201n }), "win32")).toBe(false);
});

test("matches on Windows when lstat reports dev 0n and fstat fills it, with matching ino and birthtimeNs", () => {
  expect(sameFile(stats({ dev: 0n }), stats({ dev: 3_600_858_474n }), "win32")).toBe(true);
});

test("rejects on Windows when lstat reports dev 0n and birthtimeNs differs", () => {
  expect(
    sameFile(
      stats({ dev: 0n, birthtimeNs: 100n }),
      stats({ dev: 3_600_858_474n, birthtimeNs: 200n }),
      "win32",
    ),
  ).toBe(false);
});

test("rejects on non-Windows when lstat dev is 0n and fstat dev differs", () => {
  expect(sameFile(stats({ dev: 0n }), stats({ dev: 100n }), "linux")).toBe(false);
  expect(sameFile(stats({ dev: 0n }), stats({ dev: 100n }), "darwin")).toBe(false);
});

test("rejects on Windows when lstat dev is non-zero and differs from fstat dev", () => {
  expect(sameFile(stats({ dev: 1n }), stats({ dev: 2n }), "win32")).toBe(false);
});
