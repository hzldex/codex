import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHub, flatten } from "../bin/session-hub.js";
import { forest, options } from "../bin/codex-tree.js";

const [root, hub, worker, other] = [1, 2, 3, 4].map(
  (n) => "00000000-0000-4000-8000-00000000000" + n,
);
const base = [
  { id: root, title: "private title" },
  { id: hub, parent: root, callback: worker },
  { id: worker, parent: hub },
];
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "hub-layout-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const create = (scope = options(["--id", root])) =>
    createHub(
      scope,
      async (extra) =>
        forest([
          ...base,
          ...(extra.includes(other)
            ? [{ id: other, folder: "elsewhere" }]
            : []),
        ]),
      forest,
      dir,
    );
  return { run: create(), create, dir };
}
const find = (v, id) => flatten(v.rows).find((row) => row.id === id);
test("moving, detaching and restoring keep creator and message provenance", async (t) => {
  const { run, create, dir } = setup(t);
  const bind = await run({ op: "bind", id: worker, parent: root, revision: 0 });
  assert.equal(find(bind, worker).parent, root);
  assert.equal(find(bind, worker).creator, hub);
  assert.equal(find(bind, hub).callback, worker);
  const detached = await run({
    op: "bind",
    id: worker,
    parent: null,
    revision: 1,
  });
  assert.equal(detached.rows.length, 2);
  assert.deepEqual(await create()(), detached);
  const restored = await run({ op: "reset", id: worker, revision: 2 });
  assert.equal(find(restored, worker).manual, false);
  assert.equal(find(restored, worker).parent, hub);
  assert.doesNotMatch(
    readFileSync(join(dir, readdirSync(dir)[0]), "utf8"),
    /private title/,
  );
});
test("cycles through automatic edges and restore are rejected", async (t) => {
  const { run } = setup(t);
  await assert.rejects(
    run({ op: "bind", id: root, parent: worker, revision: 0 }),
    /Circular/,
  );
  await run({ op: "bind", id: worker, parent: null, revision: 0 });
  await run({ op: "bind", id: root, parent: worker, revision: 1 });
  await assert.rejects(
    run({ op: "reset", id: worker, revision: 2 }),
    /Circular/,
  );
  assert.equal((await run()).revision, 2);
});
test("stale panels cannot overwrite state and folded parents reopen on drop", async (t) => {
  const { run, create } = setup(t);
  await run({ op: "fold", ids: [root, hub], revision: 0 });
  assert.ok(find(await create()(), hub).folded);
  await assert.rejects(
    create()({ op: "fold", ids: [], revision: 0 }),
    /View changed/,
  );
  const view = await run({ op: "bind", id: worker, parent: hub, revision: 1 });
  assert.ok(flatten(view.rows).every((r) => !r.folded));
  assert.equal((await create(options(["--id", other]))()).revision, 0);
});
test("explicit cross-directory addition, binding and removal only affect this view", async (t) => {
  const { run } = setup(t);
  await assert.rejects(run({ op: "add", id: "bad", revision: 0 }));
  await assert.rejects(
    run({ op: "add", id: other.replace(/4$/, "9"), revision: 0 }),
    /not available/,
  );
  await assert.rejects(
    run({ op: "bind", id: worker, parent: other, revision: 0 }),
  );
  await run({ op: "add", id: other, revision: 0 });
  const moved = await run({ op: "bind", id: hub, parent: other, revision: 1 });
  assert.equal(find(moved, hub).parent, other);
  const removed = await run({ op: "remove", id: other, revision: 2 });
  assert.equal(find(removed, other), undefined);
  assert.equal(find(removed, hub).parent, root);
  assert.deepEqual(removed.extra, []);
});
