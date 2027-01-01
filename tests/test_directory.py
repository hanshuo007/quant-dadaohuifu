from pathlib import Path
import json
from datetime import datetime, UTC, timedelta
import pytest

from pipeline import aliases, directory


def test_only_exact_issuer_symbol_pairs_are_enriched():
    text = ('v_usKO="200~可口可乐~KO.N~1";\n'
            'v_usF="200~错误~X.N~2";\n'
            'v_usX="200~另一家公司~X.N~3";\n')
    assert aliases.parse(text.encode("gbk"), {"KO","F"}) == {"KO":"可口可乐"}


def test_directory_integrity_gates():
    data=json.loads((Path(__file__).parents[1]/"catalog.json").read_bytes())
    assert directory.healthy(data) <= datetime.now(UTC)
    with pytest.raises(ValueError):
        directory.healthy({**data, "stocks":data["stocks"][:9000]})
    with pytest.raises(ValueError):
        directory.healthy({**data, "stocks":data["stocks"]+[data["stocks"][0]]})
    with pytest.raises(ValueError):
        directory.healthy({**data, "generated_at":(datetime.now(UTC)+timedelta(days=2)).isoformat()})
