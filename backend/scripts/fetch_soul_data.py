"""Refresh only Soul option tables from Nexon's disclosure (no runtime network).

Run as: python -m backend.scripts.fetch_soul_data [--source-dir HTML_DIRECTORY]
The offline directory must contain soul-{grade}-{level}.tmp.html for grades/levels 1–4.
Mechanics and provenance in soul_kms.json remain manually source-reviewed.
"""
import argparse
from datetime import datetime, timezone
from html import unescape
from http.cookiejar import CookieJar
import json
from pathlib import Path
import re
from urllib.parse import urlencode
from urllib.request import build_opener, HTTPCookieProcessor, Request

from backend.calc.soul_configuration import REGIONAL_CONFIGS, RANKS, validate_soul_config


BASE = 'https://maplestory.nexon.com/Guide/OtherProbability/cube/'
EFFECTS = {'STR': 'STR', 'DEX': 'DEX', 'INT': 'INT', 'LUK': 'LUK',
           '최대 HP': 'MAX_HP', '최대 MP': 'MAX_MP', '공격력': 'ATT', '마력': 'MAGIC_ATT',
           '방어력': 'DEF', '이동속도': 'SPEED', '점프력': 'JUMP', '올스탯': 'ALL_STATS',
           '크리티컬 확률': 'CRIT_RATE', '데미지': 'DAMAGE',
           '몬스터 방어율 무시': 'IED', '보스 몬스터 데미지': 'BOSS_DAMAGE'}


def parse_tables(html):
    tables = []
    for table in re.findall(r'<table\b[^>]*>(.*?)</table>', html, re.S):
        rows = []
        for row in re.findall(r'<tr\b[^>]*>(.*?)</tr>', table, re.S):
            cells = [unescape(re.sub('<[^>]+>', '', cell)).strip()
                     for cell in re.findall(r'<td\b[^>]*>(.*?)</td>', row, re.S)]
            if len(cells) == 2 and re.fullmatch(r'[\d.]+%', cells[1]):
                rows.append((cells[0], cells[1][:-1]))
        if rows:
            tables.append(rows)
    if len(tables) != 3:
        raise ValueError('Expected three Soul option tables')
    return tables


def parse_option(label):
    proc = re.fullmatch(r'공격 시 ([\d.]+)% 확률로 ([\d.]+)의 (HP|MP) 회복', label)
    if proc:
        chance, amount, stat = proc.groups()
        return f'{stat}_RECOVERY_ON_ATTACK', dict(amount=amount, trigger_chance_percent=chance, label_ko=label)
    match = re.fullmatch(r'(.+?) \+([\d.]+)(%?)', label)
    if not match:
        raise ValueError(f'Unknown Soul option: {label}')
    name, amount, percent = match.groups()
    return EFFECTS[name] + ('_PCT' if percent else ''), dict(amount=amount, label_ko=label)


def update_options(config, pages):
    options = {}
    for level in range(1, 5):
        for grade in range(1, 5):
            rank = RANKS[grade]
            tables = parse_tables(pages[grade, level])
            prime_count = len(tables[0])
            for line_number, rows in enumerate(tables, 1):
                # Nexon lists the entire lower rank first, then the current rank.
                # Never deduplicate by display text: SPEED/JUMP can have equal values.
                boundary = 0 if line_number == 1 else len(rows) - prime_count
                if boundary < 0 or [r[0] for r in rows[boundary:]] != [r[0] for r in tables[0]]:
                    raise ValueError('Unexpected prime option ordering')
                probabilities = {}
                for index, (label, probability) in enumerate(rows):
                    source_rank = RANKS[grade - 1] if index < boundary else rank
                    effect, value = parse_option(label)
                    key = f'{source_rank}:{effect}'
                    option = options.setdefault(key, dict(source_rank=source_rank, effect=effect, values={'0': None}))
                    previous = option['values'].setdefault(str(level), value)
                    if previous != value or key in probabilities:
                        raise ValueError('Inconsistent or duplicate Soul option identity')
                    probabilities[key] = probability
                line = config['potential'][rank]['lines'][str(line_number)]
                if level == 1:
                    line['option_probabilities_percent'] = probabilities
                elif line['option_probabilities_percent'] != probabilities:
                    raise ValueError('Option probabilities changed with amplification; review schema')
    config['options'] = options
    config['options_retrieved_at'] = datetime.now(timezone.utc).isoformat()
    validate_soul_config(config)
    return config


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-dir', type=Path)
    args = parser.parse_args()
    opener = build_opener(HTTPCookieProcessor(CookieJar()))
    if args.source_dir is None:
        opener.open(BASE + 'Soulpotential', timeout=60).read()
    pages = {}
    for grade in range(1, 5):
        for level in range(1, 5):
            if args.source_dir is not None:
                html = (args.source_dir / f'soul-{grade}-{level}.tmp.html').read_text(encoding='utf-8-sig')
            else:
                request = Request(BASE + 'GetSoulPotentialProbList',
                                  data=urlencode(dict(nGrade=grade, nLevel=level)).encode(),
                                  headers={'X-Requested-With': 'XMLHttpRequest', 'Referer': BASE + 'Soulpotential'})
                html = opener.open(request, timeout=60).read().decode('utf-8-sig')
            pages[grade, level] = html
    path = REGIONAL_CONFIGS['KMS']
    config = update_options(json.loads(path.read_text(encoding='utf-8')), pages)
    path.write_text(json.dumps(config, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'Validated {len(config["options"])} Soul options across 16 disclosure tables')


if __name__ == '__main__':
    main()
