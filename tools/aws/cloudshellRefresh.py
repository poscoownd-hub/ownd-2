"""승인한 기존 OWND 환경에 서버용 Jev 설정만 병합한다. 비밀값 출력/파일 저장 금지."""
from urllib.parse import urlsplit
from ipaddress import ip_network
import json


def non_ipv6_permissions(permissions):
    # AWS는 같은 protocol/port의 IPv4·IPv6 범위를 한 permission에 합쳐 반환할 수 있다.
    rows = []
    for permission in permissions:
        row = {key: value for key, value in permission.items() if key != "Ipv6Ranges"}
        if any(row.get(key) for key in ("IpRanges", "UserIdGroupPairs", "PrefixListIds")):
            rows.append(row)
    return sorted(rows, key=lambda row: json.dumps(row, sort_keys=True))



def choose_ipv6_subnets(cidr, occupied, count):
    block = ip_network(cidr)
    if block.version != 6 or block.prefixlen >= 64 or count < 1:
        raise ValueError("IPv6 /64 서브넷을 나눌 수 없는 대역")
    used = [ip_network(value) for value in occupied]
    chosen = []
    for subnet in block.subnets(new_prefix=64):
        if not any(subnet.overlaps(existing) for existing in used):
            chosen.append(str(subnet))
            if len(chosen) == count:
                return chosen
    raise ValueError("사용 가능한 IPv6 대역 부족")


def merge_jev_environment(before, source):
    base = source.get("JEV_BASE_URL", "")
    key = source.get("JEV_API_KEY", "")
    if not base or not key.strip():
        raise ValueError("Jev URL/키 설정 필요")
    url = urlsplit(base if "://" in base else "https://" + base)
    if url.scheme != "https" or url.hostname != "api.typesafe.ai" or url.username or url.password or url.query or url.fragment:
        raise ValueError("검토한 Jev HTTPS 호스트만 허용")
    return {**before, "JEV_BASE_URL": base, "JEV_API_KEY": key}
