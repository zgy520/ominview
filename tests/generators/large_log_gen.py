"""Deterministic >1 GB realistic production microservice log generator for OmniView QA."""

from __future__ import annotations

import argparse
import datetime as dt
import json
import random
import time
from pathlib import Path

SERVICES = (
    "api-gateway",
    "order-svc",
    "payment-svc",
    "auth-svc",
    "search-engine",
    "inventory-svc",
    "worker-pool",
)

ENDPOINTS = (
    ("GET", "/api/v2/orders/list", 200),
    ("POST", "/api/v2/orders/create", 201),
    ("POST", "/api/v2/payments/notify", 200),
    ("GET", "/api/v2/catalog/search", 200),
    ("GET", "/api/v1/users/profile", 200),
    ("POST", "/api/v2/inventory/reserve", 200),
    ("POST", "/api/v2/auth/refresh", 200),
    ("GET", "/api/v2/reports/export", 202),
    ("GET", "/api/v2/orders/detail", 404),
    ("POST", "/api/v2/payments/confirm", 502),
    ("POST", "/api/v2/inventory/deduct", 409),
)

SQL_TABLES = ("t_orders", "t_order_items", "t_inventory_sku", "t_payment_tx", "t_audit_log")


def _build_per_second_block(ts: dt.datetime, rng: random.Random, burst_size: int = 80) -> bytes:
    """Builds a realistic 1-second batch of mixed microservice log entries."""
    ts_prefix = ts.strftime("%Y-%m-%d %H:%M:%S")
    epoch_sec = int(ts.timestamp())
    lines: list[str] = []

    for idx in range(burst_size):
        ms = (idx * 1000 // burst_size + rng.randint(0, 9)) % 1000
        svc = SERVICES[(idx + rng.randint(0, 2)) % len(SERVICES)]
        worker = f"worker-{(idx % 16) + 1:02d}"
        trace_id = f"{epoch_sec:08x}{idx:04x}{rng.getrandbits(32):08x}"
        ip = f"10.{(epoch_sec + idx) % 240 + 1}.{(idx * 7) % 250 + 1}.{(rng.randint(2, 250))}"
        uid = 100000 + ((epoch_sec * 13 + idx * 97) % 899999)
        roll = (idx + rng.randint(0, 99)) % 100

        if roll < 42:
            method, path, status = ENDPOINTS[rng.randint(0, len(ENDPOINTS) - 3)]
            latency_ms = round(rng.uniform(4.2, 85.0), 1)
            resp_bytes = rng.randint(248, 18432)
            lines.append(
                f"{ts_prefix}.{ms:03d} INFO  [{svc}] [{worker}] trace={trace_id} "
                f"http_access client={ip} uid={uid} method={method} path={path} "
                f"status={status} latency_ms={latency_ms} bytes={resp_bytes}"
            )
        elif roll < 62:
            order_no = f"ORD{ts.strftime('%Y%m%d')}{epoch_sec % 100000:05d}{idx:03d}"
            sku = f"SKU-{(idx * 19 + 101) % 9000 + 1000}"
            amount = f"{rng.uniform(19.9, 2499.0):.2f}"
            action = (
                "订单创建成功"
                if svc == "order-svc"
                else ("库存扣减成功" if svc == "inventory-svc" else "支付流水已落库")
            )
            lines.append(
                f"{ts_prefix}.{ms:03d} INFO  [{svc}] [{worker}] trace={trace_id} "
                f"{action} order_no={order_no} sku={sku} uid={uid} amount_cny={amount} region=cn-east-1"
            )
        elif roll < 76:
            table = SQL_TABLES[idx % len(SQL_TABLES)]
            cost_ms = rng.randint(120, 980)
            rows = rng.randint(50, 24000)
            lines.append(
                f"{ts_prefix}.{ms:03d} WARN  [{svc}] [{worker}] trace={trace_id} "
                f"slow_sql table={table} cost_ms={cost_ms} rows_scanned={rows} "
                f"query=\"SELECT id, status, updated_at FROM {table} WHERE tenant_id=? ORDER BY id DESC LIMIT 50\""
            )
        elif roll < 86:
            audit_payload = json.dumps(
                {
                    "event": "session.token.verify",
                    "uid": uid,
                    "client_ip": ip,
                    "mfa": idx % 3 == 0,
                    "cache_hit": idx % 5 != 0,
                    "ttl_sec": 3600 - (idx * 11 % 900),
                },
                separators=(",", ":"),
                ensure_ascii=False,
            )
            lines.append(
                f"{ts_prefix}.{ms:03d} DEBUG [{svc}] [{worker}] trace={trace_id} audit={audit_payload}"
            )
        elif roll < 94:
            lag = rng.randint(150, 4800)
            part = idx % 12
            lines.append(
                f"{ts_prefix}.{ms:03d} WARN  [{svc}] [{worker}] trace={trace_id} "
                f"kafka_consumer_lag topic=order.events partition={part} lag={lag} "
                f"上游支付网关重试 attempt={(idx % 3) + 1}/3"
            )
        else:
            method, path, status = ENDPOINTS[rng.randint(len(ENDPOINTS) - 2, len(ENDPOINTS) - 1)]
            lines.append(
                f"{ts_prefix}.{ms:03d} ERROR [{svc}] [{worker}] trace={trace_id} "
                f"upstream_request_failed method={method} path={path} status={status} "
                f"uid={uid} error=\"UpstreamTimeoutException: read timed out after 3000ms\"\n"
                f"    at com.omniview.platform.gateway.UpstreamHttpClient.execute(UpstreamHttpClient.java:184)\n"
                f"    at com.omniview.platform.order.OrderDispatchService.dispatch(OrderDispatchService.java:92)\n"
                f"    at com.omniview.platform.worker.AsyncTaskRunner.run(AsyncTaskRunner.java:61)"
            )

    return ("\n".join(lines) + "\n").encode("utf-8")


def _incident_marker(ts: dt.datetime, stage_label: str, trace_suffix: str) -> bytes:
    ts_str = ts.strftime("%Y-%m-%d %H:%M:%S.999")
    block = (
        f"{ts_str} FATAL [payment-svc] [worker-01] trace=deadbeef{trace_suffix} "
        f"CRITICAL_INCIDENT_MARKER stage={stage_label} reason=\"支付回调验签失败 / OutOfMemoryError guard triggered\" "
        f"node=prod-hz-04 heap_used_mb=3982 heap_max_mb=4096\n"
        f"java.lang.OutOfMemoryError: Java heap space\n"
        f"    at com.omniview.platform.payment.SettlementBatchLoader.loadChunk(SettlementBatchLoader.java:247)\n"
        f"    at com.omniview.platform.payment.ReconcileJob.execute(ReconcileJob.java:118)\n"
    )
    return block.encode("utf-8")


def generate_large_log(out_path: Path, size_mb: int, seed: int) -> dict[str, object]:
    """Streams deterministic, realistic production log data until >= size_mb MiB."""
    started = time.perf_counter()
    target_bytes = max(1, size_mb) * 1024 * 1024
    out_path.parent.mkdir(parents=True, exist_ok=True)
    rng = random.Random(seed)

    # Pre-build 240 varied 1-second templates (~16 KB each) so generation runs at disk write speed
    # while patching the real advancing YYYY-MM-DD HH:MM:SS date prefix cleanly in-flight.
    base_ts = dt.datetime(2026, 12, 3, 0, 0, 0)
    template_count = 240
    blocks: list[tuple[bytes, int]] = []
    for i in range(template_count):
        raw = _build_per_second_block(base_ts + dt.timedelta(seconds=i), rng, burst_size=90)
        line_cnt = raw.count(b"\n")
        blocks.append((raw, line_cnt))

    # Build a timestamp-stamped stream using an 8 MB write buffer
    written_bytes = 0
    total_lines = 0
    sec_offset = 0
    mid_incident_written = False
    start_incident_written = False
    end_incident_written = False
    halfway_bytes = target_bytes // 2
    near_end_bytes = int(target_bytes * 0.96)

    buffer = bytearray()
    flush_threshold = 8 * 1024 * 1024

    with out_path.open("wb", buffering=8 * 1024 * 1024) as f:
        while written_bytes + len(buffer) < target_bytes:
            cur_ts = base_ts + dt.timedelta(seconds=sec_offset)
            if not start_incident_written:
                inc = _incident_marker(cur_ts, "early_warmup", "0001")
                buffer.extend(inc)
                total_lines += inc.count(b"\n")
                start_incident_written = True

            current_total = written_bytes + len(buffer)
            if not mid_incident_written and current_total >= halfway_bytes:
                inc = _incident_marker(cur_ts, "midpoint_peak", "0002")
                buffer.extend(inc)
                total_lines += inc.count(b"\n")
                mid_incident_written = True
            if not end_incident_written and current_total >= near_end_bytes:
                inc = _incident_marker(cur_ts, "late_tail", "0003")
                buffer.extend(inc)
                total_lines += inc.count(b"\n")
                end_incident_written = True

            raw_tpl, line_cnt = blocks[sec_offset % template_count]
            # Replace template timestamp prefix to keep dates advancing realistically across hours/days
            tpl_ts = (base_ts + dt.timedelta(seconds=sec_offset % template_count)).strftime(
                "%Y-%m-%d %H:%M:%S"
            ).encode("ascii")
            cur_prefix = cur_ts.strftime("%Y-%m-%d %H:%M:%S").encode("ascii")
            stamped = raw_tpl if tpl_ts == cur_prefix else raw_tpl.replace(tpl_ts, cur_prefix)

            buffer.extend(stamped)
            total_lines += line_cnt
            sec_offset += 1

            if len(buffer) >= flush_threshold:
                f.write(buffer)
                written_bytes += len(buffer)
                buffer.clear()

        # Append final tail incident marker and flush
        tail_ts = base_ts + dt.timedelta(seconds=sec_offset)
        tail_marker = _incident_marker(tail_ts, "eof_verify", "9999")
        buffer.extend(tail_marker)
        total_lines += tail_marker.count(b"\n")
        if buffer:
            f.write(buffer)
            written_bytes += len(buffer)
            buffer.clear()

    elapsed = time.perf_counter() - started
    actual_bytes = out_path.stat().st_size
    return {
        "path": str(out_path),
        "bytes": actual_bytes,
        "mib": round(actual_bytes / (1024 * 1024), 2),
        "gib": round(actual_bytes / (1024 * 1024 * 1024), 3),
        "lines": total_lines,
        "seconds_covered": sec_offset,
        "elapsed_sec": round(elapsed, 2),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate a realistic >1 GB log file for OmniView QA")
    parser.add_argument(
        "--out",
        type=Path,
        default=Path("tests/.generated/text/production_service_1gb.log"),
        help="Output .log path",
    )
    parser.add_argument("--size-mb", type=int, default=1100, help="Minimum file size in MiB (default: 1100)")
    parser.add_argument("--seed", type=int, default=20261203, help="Deterministic RNG seed")
    args = parser.parse_args()

    result = generate_large_log(args.out, args.size_mb, args.seed)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
