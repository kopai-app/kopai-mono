---
"@kopai/collector": patch
"@kopai/app": patch
"@kopai/sqlite-datasource": patch
---

Answer a fully accepted OTLP export with an empty response instead of `{"partialSuccess":{"rejectedSpans":""}}`. The empty string is not a valid OTLP/JSON int64, so strict clients such as the PHP SDK reported every export to local Kopai as failed, though the data was stored. Protobuf responses now match: no partial_success on full success. The SQLite datasource reports nothing rejected as `{}` instead of empty strings. Real rejection counts and warning messages are still returned.
