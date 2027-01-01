// Make the review page self-contained within docs/2.3.0. No saved profiles,
// authentication material, application scripts or external requests.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const dir = path.resolve("docs/2.3.0/boards");
const plates = path.resolve("build/qa/plates23");
const themes = ["mucha", "futurism", "minimal"];
const scenes = ["nsho", "4isl", "fog", "ttd", "ftri", "clvi", "piri", "wond", "new"];
const read = (f) => fs.readFileSync(path.join(plates, f));

const list = [];
for (const era of ["before", "after"]) {
  const index = JSON.parse(read(era + ".json"));
  for (const key of scenes)
    for (const skin of themes) {
      const base = key + "-" + skin;
      assert.deepEqual(index[base], [1202, 728]);
      const name = base + "-" + era + ".png";
      const img = read(name);
      assert.deepEqual([img.readUInt32BE(16), img.readUInt32BE(20)], index[base]);
      if (era === "after") assert.ok(!img.equals(read(base + "-before.png")));
      list.push(name);
    }

}
assert.equal(list.length, 54);
fs.mkdirSync(dir, { recursive: true });
for (const name of [...list, "picker-after.png", "wonders-after.png"]) {
  fs.copyFileSync(path.join(plates, name), path.join(dir, name));
}
fs.copyFileSync("client/sea/art/naval-23/scenarios.webp", path.join(dir, "titles.webp"));
console.log("Published 27 pairs, plus the scenario picker and wonder details.");
