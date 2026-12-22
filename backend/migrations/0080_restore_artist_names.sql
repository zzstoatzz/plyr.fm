-- The artist names people typed on the old plyr.fm. It kept them only in its
-- own database, so the move to this backend dropped them and these artists
-- showed their bsky name instead. This is a default owned by the appview,
-- never written to anyone's repo: an artist name on fm.plyr.actor.profile wins
-- over it (postgres_actor_identity_store.zig).
--
-- The rows below are the whole list, so running migrations rebuilds it. A name
-- is here only if it isn't a handle, the artist's newest track is still
-- credited to it, and it differs from their bsky name by more than case or
-- symbols; anything else was outdated or not lost.
CREATE TABLE plyr_index.restored_artist_names (
    did TEXT PRIMARY KEY CHECK (did LIKE 'did:%'),
    name TEXT NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 640)
);

INSERT INTO plyr_index.restored_artist_names (did, name) VALUES
    ('did:plc:ncwcsl2uejt5ci5qgn7spgis', 'a hangry mouse'),
    ('did:plc:fgdxbgj53uq3km3jiovqb3ex', 'Alex'),
    ('did:plc:6r5lmfugglmlsgvundyzt6z4', 'Blue Cat'),
    ('did:plc:ehm5iymhdfro453ppjv2gutz', 'clicker'),
    ('did:plc:tebyc5u5qafmrqdmdmdgbb6c', 'Euro City (Band)'),
    ('did:plc:acrb7ikebyfdxfam6im4mrer', 'flarainnotacritic'),
    ('did:plc:s2rczyxit2v5vzedxqs326ri', 'gggiiirrrlllsss'),
    ('did:plc:ohgsqpfsbocaaxusxqlgfvd7', 'Jeffery Hicks'),
    ('did:plc:vvnpvyrbcq4qh2pzqsaspf6v', 'kn00t'),
    ('did:plc:oo6o2sqzpny4zfl7zmo6bjly', 'lularia'),
    ('did:plc:ginoj4p5psvqekr6xjptykll', 'Madeleine Jessa Mu'),
    ('did:plc:n2romueix7j5qqlc6n4263qv', 'Markmix'),
    ('did:plc:erqwpimsmwnzohwoiojsy22z', 'mfzx'),
    ('did:plc:k644h4rq5bjfzcetgsa6tuby', 'mid 123'),
    ('did:plc:or2puqvwdqh7toecxthdh7ak', 'MoffMother'),
    ('did:plc:ahk7uma2kp7wy5dnp3yohl4q', 'Mouton Rayé'),
    ('did:plc:h5sfne2oju5qo4ot2vqi5vpy', 'Nicole Fox'),
    ('did:plc:cz3q72eppnwsgibzkgtidk7w', 'rwxae'),
    ('did:plc:it7bolrdc3pmsn7fw2ybhtev', 'tarzandra'),
    ('did:plc:v4zpi74gy7enfiwke7hmoxv5', 'The Homonuclear'),
    ('did:plc:fip3nyk6tjo3senpq4ei2cxw', 'Vic Walker'),
    ('did:plc:zwymbbwn5qb3zchjtgrm7ytx', 'Warklo');

-- Show them now; the refresher keeps them from here on.
UPDATE plyr_index.actor_identities AS ai
SET display_name = restored.name
FROM plyr_index.restored_artist_names AS restored
WHERE ai.did = restored.did AND NOT EXISTS (
    SELECT 1 FROM plyr_index.profile_records AS pr
    WHERE pr.owner_did = ai.did AND pr.rkey = 'self' AND NOT pr.deleted
      AND btrim(pr.display_name) <> ''
);
