const crypto = require("crypto");
const coll = db.getSiblingDB("fragtest").getCollection("bigdocs");
coll.createIndex({ seq: 1 });
coll.createIndex({ tag: 1, seq: 1 });

// Pool of 50 random ~100 KB strings (random data cannot be compressed)
const pool = [];
for (let k = 0; k < 50; k++) pool.push(crypto.randomBytes(75 * 1024).toString("base64"));

const TOTAL = 300000;   // ~30 GB on disk. Lower it if disk space is limited.
const BATCH = 200;

for (let i = 0; i < TOTAL; i += BATCH) {
  const docs = [];
  for (let j = i; j < i + BATCH && j < TOTAL; j++) {
    docs.push({ seq: j, tag: "t" + (j % 50), pad: pool[j % 50], ts: new Date() });
  }
  coll.insertMany(docs, { ordered: false });
  if (i % 10000 === 0) print(new Date().toISOString() + " inserted " + i);
}

// Delete 2 of every 3 docs → about 66% of the file becomes free space
const r = coll.deleteMany({ seq: { $not: { $mod: [3, 0] } } });
print("deleted " + r.deletedCount);
print("done");
