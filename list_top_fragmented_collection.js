// frag_top.js - list the top N fragmented collections (read-only, safe to run anytime)
//
// Usage:
//   mongosh "mongodb://user:creds@host:27017/?authSource=admin&directConnection=true" frag_top.js
//   TOP_N=20 TARGET_MB=10240 mongosh "..." frag_top.js
//
// Uses the same metric as the wrapper: WiredTiger "file bytes available for reuse".
// Run it on the node you plan to compact (each node has its own files).

const TOP_N     = parseInt(process.env.TOP_N || "10");
const TARGET_MB = parseInt(process.env.TARGET_MB || "10240");   // same as PER_COLLECTION_TARGET_MB
const SKIP_DBS  = ["local", "config", "admin"];
const MB = 1048576;

// Number(): large WiredTiger stats come back as BSON Long, and Long + number
// does string concatenation in JS ("21922..." + "8..." → garbage), so convert first.
const reuseBytes = s => (s && s["block-manager"])
  ? Number(s["block-manager"]["file bytes available for reuse"] || 0) : 0;

const rows = [];

db.getMongo().getDBNames().forEach(dbName => {
  if (SKIP_DBS.includes(dbName)) return;
  const cdb = db.getSiblingDB(dbName);

  // type: "collection" skips views; timeseries show up via their system.buckets.* collection
  cdb.getCollectionInfos({ type: "collection" }, { nameOnly: true }).forEach(info => {
    const collName = info.name;
    if (collName.startsWith("system.") && !collName.startsWith("system.buckets.")) return;

    try {
      const st = cdb.getCollection(collName).stats({ indexDetails: true });

      const collFree = reuseBytes(st.wiredTiger);
      let idxFree = 0, maxIdxFree = 0, maxIdxName = "";
      Object.entries(st.indexDetails || {}).forEach(([name, ix]) => {
        const f = reuseBytes(ix);
        idxFree += f;
        if (f > maxIdxFree) { maxIdxFree = f; maxIdxName = name; }
      });

      const total = collFree + idxFree;
      if (total === 0) return;

      const onDisk = Number(st.storageSize || 0) + Number(st.totalIndexSize || 0);
      // compact's freeSpaceTargetMB is checked per file, so eligibility uses the largest single file
      const maxFile = Math.max(collFree, maxIdxFree);

      rows.push({
        ns: dbName + "." + collName,
        reuseMB: Math.round(total / MB),
        collMB: Math.round(collFree / MB),
        idxMB: Math.round(idxFree / MB),
        biggestIdx: maxIdxName ? maxIdxName + " (" + Math.round(maxIdxFree / MB) + " MB)" : "-",
        onDiskMB: Math.round(onDisk / MB),
        fragPct: onDisk ? Math.round(total * 100 / onDisk) : 0,
        eligible: Math.round(maxFile / MB) >= TARGET_MB ? "YES" : "no"
      });
    } catch (e) {
      print("skip " + dbName + "." + collName + ": " + e.message);
    }
  });
});

rows.sort((a, b) => b.reuseMB - a.reuseMB);
const top = rows.slice(0, TOP_N);

print("\nNode: " + db.hello().me + "  (isWritablePrimary=" + db.hello().isWritablePrimary + ")");
print("Top " + TOP_N + " fragmented collections  |  compact eligibility threshold: " + TARGET_MB + " MB per file\n");

if (top.length === 0) {
  print("No reusable space found in any collection.");
} else {
  console.table(top);
  const totalReuse = rows.reduce((s, r) => s + r.reuseMB, 0);
  print("Total reusable across all " + rows.length + " collections: " + totalReuse + " MB");
  print("Eligible for compact (>= " + TARGET_MB + " MB in one file): " +
        top.filter(r => r.eligible === "YES").length + " of top " + top.length);
}
