"""plyrfm: plyr.fm from the command line."""

from __future__ import annotations

import sys
from collections.abc import Iterable
from pathlib import Path
from typing import Annotated, NoReturn

import cyclopts
import httpx
from atproto_oauth.exceptions import OAuthError
from rich.console import Console
from rich.table import Table

from plyrfm._internal.config import Settings
from plyrfm._internal.core import AuthRequired, NotFound, PlyrError
from plyrfm._internal.private import new_upload_key
from plyrfm._internal.types import Collection, Track, Written
from plyrfm.client import PlyrClient

console = Console()

app = cyclopts.App(
    name="plyrfm",
    help="plyr.fm from the command line. private tracks use PLYR_HANDLE and browser OAuth. public writes use PLYR_HANDLE and PLYR_APP_PASSWORD.",
    help_flags=["--help", "-h"],
)

Limit = Annotated[int, cyclopts.Parameter("--limit", help="how many")]
Cursor = Annotated[str | None, cyclopts.Parameter("--cursor", help="next page")]


def _error(msg: str) -> NoReturn:
    console.print(f"[red]error:[/] {msg}")
    sys.exit(1)


def _client() -> PlyrClient:
    return PlyrClient()


def _run(fn):  # type: ignore[no-untyped-def]
    try:
        return fn()
    except OAuthError:
        _error("could not authorize private tracks. check the account and browser consent")
    except AuthRequired as e:
        _error(e.message)
    except NotFound:
        _error("not found")
    except PlyrError as e:
        _error(str(e))
    except (ValueError, PermissionError, RuntimeError, FileNotFoundError) as e:
        _error(str(e))
    except httpx.HTTPError as e:
        _error(f"couldn't reach plyr.fm: {e}")


def _tracks(tracks: Iterable[Track], title: str, next_cursor: str | None = None) -> None:
    rows = list(tracks)
    if not rows:
        console.print("nothing here")
        return
    table = Table(title=title)
    table.add_column("id", style="cyan", no_wrap=True)
    table.add_column("title")
    table.add_column("artist")
    table.add_column("plays", justify="right")
    table.add_column("likes", justify="right")
    for t in rows:
        table.add_row(
            t.id, t.title, t.artist_name, str(t.metrics.play_count), str(t.metrics.like_count)
        )
    console.print(table)
    if next_cursor:
        console.print(f"[dim]more: --cursor {next_cursor}[/]")


def _collections(items: Iterable[Collection], title: str, next_cursor: str | None = None) -> None:
    rows = list(items)
    if not rows:
        console.print("nothing here")
        return
    table = Table(title=title)
    table.add_column("id", style="cyan", no_wrap=True)
    table.add_column("name")
    table.add_column("by")
    table.add_column("tracks", justify="right")
    for c in rows:
        owner = c.owner.profile.handle if c.owner.profile else c.owner.did
        table.add_row(c.id, c.name, owner, str(c.metrics.member_count))
    console.print(table)
    if next_cursor:
        console.print(f"[dim]more: --cursor {next_cursor}[/]")


def _written(verb: str, w: Written) -> None:
    if w.status == "rejected":
        _error(f"plyr.fm didn't accept it: {w.reason or 'no reason given'} ({w.uri})")
    note = (
        ""
        if w.status == "indexed"
        else f" [dim](plyr.fm: {w.status}; it shows up within seconds)[/]"
    )
    console.print(f"[green]{verb}:[/] {w.url}{note}")


def _split_tags(values: list[str] | None) -> list[str] | None:
    if values is None:
        return None
    return [t.strip() for v in values for t in v.split(",") if t.strip()]


# -- tracks ------------------------------------------------------------------

tracks_app = cyclopts.App(name="tracks", help="find, upload and change tracks.")
app.command(tracks_app)


@tracks_app.command(name="list")
def tracks_list(
    *,
    limit: Limit = 20,
    cursor: Cursor = None,
    artist: Annotated[str | None, cyclopts.Parameter("--artist", help="handle or DID")] = None,
    tag: Annotated[list[str] | None, cyclopts.Parameter("--tag", alias="-t")] = None,
) -> None:
    """public tracks, newest first."""
    page = _run(lambda: _client().tracks.list(limit=limit, cursor=cursor, artist=artist, tags=tag))
    _tracks(page, "tracks", page.next_cursor)


@tracks_app.command(name="get")
def tracks_get(track: str) -> None:
    """one track, by id, link or AT URI."""
    t = _run(lambda: _client().tracks.get(track))
    console.print(f"[bold]{t.title}[/] by {t.artist_name}")
    console.print(f"[dim]plays:[/] {t.metrics.play_count}  [dim]likes:[/] {t.metrics.like_count}")
    if t.metadata.album:
        console.print(f"[dim]album:[/] {t.metadata.album}")
    if t.tags:
        console.print(f"[dim]tags:[/] {', '.join(t.tags)}")
    if t.metadata.duration_seconds:
        m, s = divmod(round(t.metadata.duration_seconds), 60)
        console.print(f"[dim]length:[/] {m}:{s:02d}")
    if t.metadata.description:
        console.print(t.metadata.description)
    console.print(f"[dim]listen:[/] {t.url}")
    console.print(f"[dim]uri:[/] {t.uri}")


def _account() -> str:
    handle = Settings().handle
    if not handle:
        raise AuthRequired("set PLYR_HANDLE to the account to authorize")
    return handle


@tracks_app.command(name="my")
def tracks_my(*, limit: Limit = 20, cursor: Cursor = None, private: bool = False) -> None:
    """your public tracks, or --private for your owner-only space."""
    if private:

        def show() -> None:
            with PlyrClient.authorize(_account()) as client:
                result = client.tracks.private(limit=limit, cursor=cursor)
                for item in result:
                    console.print(
                        item.model_dump_json(), markup=False, highlight=False, soft_wrap=True
                    )
                if result.next_cursor:
                    console.print("more: --cursor", result.next_cursor, markup=False)
                if not result and not result.next_cursor:
                    console.print("no private tracks")

        _run(show)
        return
    page = _run(lambda: _client().tracks.my(limit=limit, cursor=cursor))
    _tracks(page, "your tracks", page.next_cursor)


@tracks_app.command(name="liked")
def tracks_liked(actor: str | None = None, *, limit: Limit = 20, cursor: Cursor = None) -> None:
    """tracks someone liked (you, if no handle is given)."""
    page = _run(lambda: _client().tracks.liked(actor, limit=limit, cursor=cursor))
    _tracks(page, "liked", page.next_cursor)


@tracks_app.command(name="top")
def tracks_top(
    *,
    period: Annotated[
        str, cyclopts.Parameter("--period", help="day, week, month or all_time")
    ] = "week",
    limit: Limit = 10,
) -> None:
    """the most liked tracks."""
    _tracks(
        _run(lambda: _client().tracks.top(period=period, limit=limit)), f"top tracks ({period})"
    )


@tracks_app.command(name="upload")
def tracks_upload(
    file: Path,
    title: str,
    *,
    album: Annotated[str | None, cyclopts.Parameter("--album")] = None,
    tag: Annotated[
        list[str] | None, cyclopts.Parameter("--tag", alias="-t", help="repeatable")
    ] = None,
    description: Annotated[str | None, cyclopts.Parameter("--description")] = None,
    image: Annotated[
        Path | None, cyclopts.Parameter("--image", help="cover art (jpg, png, webp)")
    ] = None,
    private: bool = False,
    upload_key: str | None = None,
) -> None:
    """publish publicly by default. --private saves only to your own space."""
    if not file.exists():
        _error(f"no such file: {file}")
    if private:

        def save() -> None:
            key = upload_key if upload_key is not None else new_upload_key()
            with PlyrClient.authorize(_account(), write=True) as client:
                console.print("retry with --private --upload-key", key, markup=False)
                written = client.tracks.upload(
                    file,
                    title,
                    album=album,
                    tags=_split_tags(tag),
                    description=description,
                    image=image,
                    private=True,
                    upload_key=key,
                )
                console.print("saved privately", written.uri, markup=False)

        _run(save)
        return
    if upload_key is not None:
        _error("--upload-key requires --private")
    with console.status("uploading to your PDS..."):
        w = _run(
            lambda: _client().tracks.upload(
                file,
                title,
                album=album,
                tags=_split_tags(tag),
                description=description,
                image=image,
            )
        )
    _written("published", w)


@tracks_app.command(name="update")
def tracks_update(
    track: str,
    *,
    title: Annotated[str | None, cyclopts.Parameter("--title")] = None,
    album: Annotated[str | None, cyclopts.Parameter("--album", help='"" clears it')] = None,
    description: Annotated[
        str | None, cyclopts.Parameter("--description", help='"" clears it')
    ] = None,
    tags: Annotated[
        str | None, cyclopts.Parameter("--tags", help="comma-separated; replaces all")
    ] = None,
) -> None:
    """change one of your tracks."""
    if all(v is None for v in (title, album, description, tags)):
        _error("nothing to change: pass --title, --album, --description or --tags")
    w = _run(
        lambda: _client().tracks.update(
            track,
            title=title,
            album=album,
            description=description,
            tags=_split_tags([tags]) if tags is not None else None,
        )
    )
    _written("updated", w)


@tracks_app.command(name="delete")
def tracks_delete(
    track: str,
    *,
    yes: Annotated[bool, cyclopts.Parameter("--yes", alias="-y", help="don't ask")] = False,
) -> None:
    """delete one of your tracks."""
    client = _client()
    t = _run(lambda: client.tracks.get(track))
    if not yes and not console.input(f"delete [bold]{t.title}[/]? [y/N] ").lower().startswith("y"):
        console.print("kept it")
        return
    _run(lambda: client.tracks.delete(t.uri))
    console.print(f"[green]deleted:[/] {t.title}")


@tracks_app.command(name="download")
def tracks_download(
    track: str,
    *,
    output: Annotated[Path | None, cyclopts.Parameter("--output", alias="-o")] = None,
) -> None:
    """save a track's audio, when its artist allows downloads."""
    with console.status("downloading..."):
        path = _run(lambda: _client().tracks.download(track, output))
    console.print(f"[green]saved:[/] {path}")


@tracks_app.command(name="like")
def tracks_like(track: str) -> None:
    _run(lambda: _client().tracks.like(track))
    console.print("[green]liked[/]")


@tracks_app.command(name="unlike")
def tracks_unlike(track: str) -> None:
    _run(lambda: _client().tracks.unlike(track))
    console.print("unliked")


# -- playlists ---------------------------------------------------------------

playlists_app = cyclopts.App(name="playlists", help="find and edit playlists.")
app.command(playlists_app)


@playlists_app.command(name="list")
def playlists_list(owner: str | None = None, *, limit: Limit = 20, cursor: Cursor = None) -> None:
    """playlists, newest first, optionally one person's."""
    page = _run(lambda: _client().playlists.list(owner, limit=limit, cursor=cursor))
    _collections(page, "playlists", page.next_cursor)


@playlists_app.command(name="my")
def playlists_my(*, limit: Limit = 20, cursor: Cursor = None) -> None:
    """your playlists."""
    page = _run(lambda: _client().playlists.my(limit=limit, cursor=cursor))
    _collections(page, "your playlists", page.next_cursor)


@playlists_app.command(name="get")
def playlists_get(playlist: str) -> None:
    p = _run(lambda: _client().playlists.get(playlist))
    _tracks(p.tracks, f"{p.name} ({p.url})")


@playlists_app.command(name="create")
def playlists_create(name: str, *tracks: str) -> None:
    """make a playlist, optionally with tracks."""
    _written("created", _run(lambda: _client().playlists.create(name, list(tracks))))


@playlists_app.command(name="add-track")
def playlists_add(playlist: str, track: str) -> None:
    _written("added", _run(lambda: _client().playlists.add_track(playlist, track)))


@playlists_app.command(name="remove-track")
def playlists_remove(playlist: str, track: str) -> None:
    _written("removed", _run(lambda: _client().playlists.remove_track(playlist, track)))


@playlists_app.command(name="rename")
def playlists_rename(playlist: str, name: str) -> None:
    _written("renamed", _run(lambda: _client().playlists.rename(playlist, name)))


@playlists_app.command(name="delete")
def playlists_delete(
    playlist: str,
    *,
    yes: Annotated[bool, cyclopts.Parameter("--yes", alias="-y", help="don't ask")] = False,
) -> None:
    client = _client()
    p = _run(lambda: client.playlists.get(playlist))
    if not yes and not console.input(f"delete [bold]{p.name}[/]? [y/N] ").lower().startswith("y"):
        console.print("kept it")
        return
    _run(lambda: client.playlists.delete(p.uri))
    console.print(f"[green]deleted:[/] {p.name}")


# -- albums, tags, artists, search -------------------------------------------

albums_app = cyclopts.App(name="albums", help="an artist's albums.")
app.command(albums_app)


@albums_app.command(name="list")
def albums_list(artist: str, *, limit: Limit = 20, cursor: Cursor = None) -> None:
    page = _run(lambda: _client().albums.list(artist, limit=limit, cursor=cursor))
    _collections(page, "albums", page.next_cursor)


@albums_app.command(name="get")
def albums_get(album: str) -> None:
    a = _run(lambda: _client().albums.get(album))
    _tracks(a.tracks, f"{a.name} ({a.url})")


tags_app = cyclopts.App(name="tags", help="browse by tag.")
app.command(tags_app)


@tags_app.command(name="list")
def tags_list(*, limit: Limit = 20, cursor: Cursor = None) -> None:
    """tags, most used first."""
    page = _run(lambda: _client().tags.list(limit=limit, cursor=cursor))
    table = Table(title="tags")
    table.add_column("tag", style="cyan")
    table.add_column("tracks", justify="right")
    table.add_column("plays", justify="right")
    for t in page:
        table.add_row(t.name, str(t.track_count), str(t.total_plays))
    console.print(table)


@tags_app.command(name="get")
def tags_get(tag: str, *, limit: Limit = 20, cursor: Cursor = None) -> None:
    """tracks with a tag."""
    page = _run(lambda: _client().tags.tracks(tag, limit=limit, cursor=cursor))
    _tracks(page, f"#{tag}", page.next_cursor)


artists_app = cyclopts.App(name="artists", help="artist profiles.")
app.command(artists_app)


@artists_app.command(name="get")
def artists_get(actor: str) -> None:
    """an artist, by handle or DID."""
    a = _run(lambda: _client().artists.get(actor))
    console.print(f"[bold]{a.display_name or a.handle}[/] @{a.handle}")
    if a.bio:
        console.print(a.bio)
    if a.support_url:
        console.print(f"[dim]support:[/] {a.support_url}")
    console.print(f"[dim]page:[/] {a.url}")


@artists_app.command(name="bio")
def artists_bio(bio: str) -> None:
    """set your plyr.fm bio ("" clears it)."""
    _run(lambda: _client().artists.update_bio(bio))
    console.print("[green]bio saved[/]")


@app.command(name="search")
def cmd_search(
    query: str,
    *,
    limit: Limit = 20,
    type: Annotated[
        list[str] | None, cyclopts.Parameter("--type", help="track, artist, album or playlist")
    ] = None,
) -> None:
    """search tracks, artists, albums and playlists."""
    hits = _run(lambda: _client().search(query, limit=limit, types=type))
    if not hits:
        console.print("nothing found")
        return
    table = Table(title=f"search: {query}")
    table.add_column("type", style="dim")
    table.add_column("title")
    table.add_column("by")
    table.add_column("link", style="cyan")
    for h in hits:
        table.add_row(h.type, h.title, h.owner.handle if h.owner else "", h.url)
    console.print(table)


@app.command(name="me")
def cmd_me() -> None:
    """sign in and say who you are."""
    s = _run(lambda: _client().me())
    console.print(f"[bold]@{s.handle}[/]  [dim]{s.did}[/]")
    console.print(f"[dim]pds:[/] {s.pds}")


def main() -> None:
    app()


if __name__ == "__main__":
    main()
