"""`python -m plyr_moderation rules [--dry-run]` | `python -m plyr_moderation serve`."""

import argparse
import os
import sys

import psycopg


def main() -> None:
    parser = argparse.ArgumentParser(prog='plyr_moderation')
    sub = parser.add_subparsers(dest='command', required=True)
    rules_cmd = sub.add_parser('rules', help='judge everything waiting against rules.toml')
    rules_cmd.add_argument('--dry-run', action='store_true', help='print verdicts, write nothing')
    sub.add_parser('serve', help='run the MCP server')
    args = parser.parse_args()

    if args.command == 'serve':
        from .server import serve

        serve()
        return

    from . import aliases, rules, runner, triage
    from .store import Store

    url = os.environ.get('DATABASE_URL')
    if not url:
        sys.exit('DATABASE_URL is not set')
    for scheme in ('postgresql+psycopg:', 'postgresql+psycopg2:', 'postgresql+asyncpg:'):
        url = url.replace(scheme, 'postgresql:')
    loaded = rules.load()
    config = triage.load()
    reader = None
    if config.mode != 'off':
        if os.environ.get('ANTHROPIC_API_KEY'):
            import anthropic

            reader = triage.Claude(anthropic.Anthropic(), config.model)
        else:
            print('ANTHROPIC_API_KEY is not set: triage skipped')
    with psycopg.connect(url) as conn:
        tally = runner.run(Store(conn, dry_run=args.dry_run), loaded, reader, config, aliases.MusicBrainz())
    print(', '.join(f'{k} {v}' for k, v in sorted(tally.items())) or 'nothing waiting without a verdict')


if __name__ == '__main__':
    main()
