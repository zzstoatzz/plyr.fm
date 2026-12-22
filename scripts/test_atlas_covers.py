import io

import atlas_covers
import httpx
from PIL import Image


def picture(color: str, size: tuple[int, int] = (90, 60)) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", size, color).save(out, "PNG")
    return out.getvalue()


def serve(pages: dict[str, bytes]) -> httpx.Client:
    def answer(request: httpx.Request) -> httpx.Response:
        body = pages.get(str(request.url))
        return httpx.Response(200, content=body) if body else httpx.Response(404)

    return httpx.Client(transport=httpx.MockTransport(answer))


def test_every_cover_lands_in_the_cell_the_map_names():
    pages = {
        "https://images.plyr.fm/images/a_thumb.webp": picture("red"),
        "https://images.plyr.fm/images/b.jpg": picture("lime"),
        "https://example.com/c.png": picture("blue"),
        "https://example.com/broken.png": b"not a picture",
    }
    urls = [
        "https://images.plyr.fm/images/a.jpg",
        "https://images.plyr.fm/images/b.jpg",
        "https://example.com/c.png",
        "https://example.com/c.png",
        "https://example.com/broken.png",
        "",
    ]
    built = atlas_covers.build(serve(pages), urls)
    assert built
    body, sheet = built
    assert sorted(sheet["urls"]) == sorted(set(urls[:3]))
    drawn = Image.open(io.BytesIO(body)).convert("RGB")
    colors = {"a.jpg": 0, "b.jpg": 1, "c.png": 2}
    for i, url in enumerate(sheet["urls"]):
        x = (i % sheet["cols"] + 0.5) * sheet["cell"]
        y = (i // sheet["cols"] + 0.5) * sheet["cell"]
        pixel = drawn.getpixel((int(x), int(y)))
        assert pixel.index(max(pixel)) == colors[url.rsplit("/", 1)[1]]


def test_the_sheet_is_named_by_its_own_bytes():
    assert (
        atlas_covers.cid(b"hello world")
        == "bafkreifzjut3te2nhyekklss27nh3k72ysco7y32koao5eei66wof36n5e"
    )


def test_no_covers_means_no_sheet():
    assert atlas_covers.build(serve({}), ["https://example.com/gone.png"]) is None
