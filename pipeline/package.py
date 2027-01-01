"""Assemble a public-only Pages artifact without sources, configuration secrets or model files."""
from pathlib import Path
import shutil
from .build import Feed, WATCHLIST


def package(root: Path) -> None:
    feed=Feed.model_validate_json((root/'news.json').read_bytes())
    if {item.symbol for item in feed.stories} != set(WATCHLIST):
        raise ValueError('Incomplete news coverage')
    target=root/'dist'
    target.mkdir(exist_ok=False)
    for name in ('index.html','app.js','engine.js','market.js','paper.js','plotly.js',
                 'pattern.js','headlines.js','finbert.js','search.js','analysis.js','catalog.json',
                 'style.css','paper.css','mark.svg','settings.json','news.json'):
        src=root/name
        if not src.is_file() or src.is_symlink() or not src.stat().st_size:
            raise ValueError(f'Invalid asset {name}')
        shutil.copyfile(src,target/name)


if __name__=='__main__':
    package(Path.cwd())
