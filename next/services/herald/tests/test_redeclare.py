from types import SimpleNamespace

from plyr_herald import profile


class Repo:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []
        self.record = {'policies': {'labelValues': ['ai']}, 'createdAt': '2025-11-30T16:41:06.324Z'}

    def get_record(self, params):
        self.calls.append(('get', params.collection))
        return SimpleNamespace(value=dict(self.record))

    def delete_record(self, data):
        self.calls.append(('delete', data.collection))

    def put_record(self, data):
        self.calls.append(('put', data.collection))
        self.put = data.record


def test_redeclare_takes_the_declaration_down_then_puts_it_back():
    repo = Repo()
    client = SimpleNamespace(com=SimpleNamespace(atproto=SimpleNamespace(repo=repo)))
    paused: list[float] = []
    profile.redeclare(
        client, 'did:plc:mod', pause=300, sleep=lambda s: (paused.append(s), repo.calls.append(('pause', '')))
    )
    assert [c[0] for c in repo.calls] == ['get', 'delete', 'pause', 'put']
    assert {c[1] for c in repo.calls if c[1]} == {'app.bsky.labeler.service'}
    assert paused == [300]
    put = repo.put.model_dump(by_alias=True, exclude_none=True)
    assert put['policies']['labelValues'] == ['ai']
    assert put['createdAt'] != '2025-11-30T16:41:06.324Z'
