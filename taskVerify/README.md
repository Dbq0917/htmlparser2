# Detail page acceptance check

Run:

```bash
bash taskVerify/run-checks.sh
```

The check generates a 239,424-record detail page, streams it through
`DetailRecordIndex` as UTF-8 bytes at 4KB, 16KB, 64KB, and 1MB boundaries, and
verifies:

- exactly 239,424 records and zero remark mismatches;
- zero U+FFFD replacement characters;
- identical record digests for two separate 16KB passes;
- `locate` returns the record's outer container and style block;
- peak RSS stays below the 360MB hard cap and the 16KB pass stays within the
  320MB target;
- the 16KB pass stays within 1300ms, with 1500ms as the hard cap.

Wall time and process CPU time are both reported. The 16KB timing gate uses the
best of two wall-clock runs because unrelated jobs sharing the host can
otherwise decide the result.

Generated data lives in `taskVerify/.work/` and is not part of the repository.
