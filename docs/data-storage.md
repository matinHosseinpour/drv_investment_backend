# Chart data storage

Each market observation keeps its timestamp, source, unit, and asset. Each model
publication keeps its input version, settings, publication time, and originating
job. Equal prices across dates or providers remain distinct observations.
Corrections must keep the original version available for historical analysis.

Completed provider downloads are eligible for byte-for-byte deduplication.
The collector creates a new run directory and retains the original filenames
and its manifest. Files with the same verified SHA-256 and filesystem ownership
and permissions share one inode through the raw object directory. Different
bytes remain separate regardless of filename. If storage cannot link the
objects, the original run files remain usable. Archived files are immutable.
Collector retries use a fresh run directory. Backups and copies should preserve
hard links where supported. Restore fixtures should verify all manifest hashes.

Gold horizon jobs and their cache can use separate paths for one physical file.
Jobs retain separate owners and IDs. A concurrent cache publication keeps the
winner's cache path. Each job still retains its own completed result. Identical
gold benchmark versions for funds use one SQLite row. A new source or corrected
value creates a separate version, and earlier embedded benchmark arrays remain
readable. The reference is written before any fund points to it.

Run the read-only inventory on an explicit storage directory.

```sh
node tools/storage-audit.cjs /path/to/chart/storage
node tools/storage-audit.cjs /path/to/chart/storage --verify-duplicates
```

The second command hashes independent files of the same size within each
archive area. Run it on a copy or when writes have paused for stable numbers.
Shared files are counted once inside each area. Counts across directories
overlap when a file has hard links in both. Allocated bytes are filesystem
blocks and may differ from logical lengths or host free space.

Existing archives are left in place. Before any historical compaction, measure
free bytes and inodes, create and restore-test a consistent backup of SQLite
and its referenced files, and verify authenticated historical views and exports.
Build a separate losslessly compressed archive for distinct historical reports.
Validate the raw bytes after decompression and all snapshot and job references
before switching readers. Keep the prior reader and storage format available
for rollback until the new readers have passed that validation. There is no
expiration, automatic purge, or in-place archive rewrite in this release.
