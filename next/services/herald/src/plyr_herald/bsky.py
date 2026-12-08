"""Posting as @moderation.plyr.fm, through its PDS with an app password."""

from typing import Protocol

from atproto import Client, client_utils, models

from .store import Ref
from .text import Segment, plain


class Messenger(Protocol):
    def message(self, recipient_did: str, segments: list[Segment]) -> None: ...


class Poster(Protocol):
    def post(
        self,
        segments: list[Segment] | tuple[Segment, ...],
        reply_to: Ref | None = None,
        image: tuple[bytes, str, tuple[int, int]] | None = None,
    ) -> Ref: ...


class Bluesky:
    def __init__(self, handle: str, password: str, expected_did: str) -> None:
        self.client = Client()
        self.client.login(handle, password)
        # an app password for the wrong account would post plyr.fm's moderation
        # somewhere else entirely
        if self.client.me is None or self.client.me.did != expected_did:
            raise SystemExit(f'signed in as {getattr(self.client.me, "did", None)}, expected {expected_did}')

    def post(
        self,
        segments: list[Segment] | tuple[Segment, ...],
        reply_to: Ref | None = None,
        image: tuple[bytes, str, tuple[int, int]] | None = None,
    ) -> Ref:
        builder = client_utils.TextBuilder()
        for segment in segments:
            if segment.link:
                builder.link(segment.text, segment.link)
            else:
                builder.text(segment.text)
        reply = None
        if reply_to:
            reply = models.AppBskyFeedPost.ReplyRef(
                root=models.ComAtprotoRepoStrongRef.Main(uri=reply_to.root_uri, cid=reply_to.root_cid),
                parent=models.ComAtprotoRepoStrongRef.Main(uri=reply_to.uri, cid=reply_to.cid),
            )
        embed = None
        if image:
            data, alt, (width, height) = image
            blob = self.client.upload_blob(data).blob
            embed = models.AppBskyEmbedImages.Main(
                images=[
                    models.AppBskyEmbedImages.Image(
                        alt=alt,
                        image=blob,
                        aspect_ratio=models.AppBskyEmbedDefs.AspectRatio(width=width, height=height),
                    )
                ]
            )
        sent = self.client.send_post(builder, reply_to=reply, embed=embed, langs=['en'])
        root = reply_to.root_uri if reply_to else sent.uri
        root_cid = reply_to.root_cid if reply_to else sent.cid
        return Ref(uri=sent.uri, cid=sent.cid, root_uri=root, root_cid=root_cid)

    def message(self, recipient_did: str, segments: list[Segment]) -> None:
        """A direct message, through bluesky's chat service, its links as
        facets the way posts carry them. The app password needs
        direct-message access, as prod's notification bot had."""
        builder = client_utils.TextBuilder()
        for segment in segments:
            if segment.link:
                builder.link(segment.text, segment.link)
            else:
                builder.text(segment.text)
        chat = self.client.with_bsky_chat_proxy().chat.bsky.convo
        convo = chat.get_convo_for_members(models.ChatBskyConvoGetConvoForMembers.Params(members=[recipient_did])).convo
        chat.send_message(
            models.ChatBskyConvoSendMessage.Data(
                convo_id=convo.id,
                message=models.ChatBskyConvoDefs.MessageInput(text=builder.build_text(), facets=builder.build_facets()),
            )
        )


class DryRun:
    """Prints what would be posted; for a look at the output without posting."""

    def __init__(self) -> None:
        self.count = 0

    def post(
        self,
        segments: list[Segment] | tuple[Segment, ...],
        reply_to: Ref | None = None,
        image: tuple[bytes, str, tuple[int, int]] | None = None,
    ) -> Ref:
        self.count += 1
        uri = f'at://did:example/app.bsky.feed.post/dry{self.count}'
        print(('  ↳ ' if reply_to else '• ') + ''.join(s.text for s in segments).replace('\n', '\n    '))
        if image:
            print(f'    [image {len(image[0])} bytes, alt: {image[1][:80]!r}]')
        return Ref(
            uri=uri,
            cid='dry',
            root_uri=reply_to.root_uri if reply_to else uri,
            root_cid=reply_to.root_cid if reply_to else 'dry',
        )

    def message(self, recipient_did: str, segments: list[Segment]) -> None:
        print(f'→ {recipient_did}\n    ' + plain(segments).replace('\n', '\n    '))
