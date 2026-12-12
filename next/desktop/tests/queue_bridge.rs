use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Write},
    process::{Command, Stdio},
};

#[test]
fn shared_queue_preserves_listener_picks_across_album_changes() {
    let mut worker = Command::new("bun")
        .arg("tests/queue-worker.ts")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = worker.stdin.take().unwrap();
    let mut output = BufReader::new(worker.stdout.take().unwrap()).lines();
    let mut send = |command: Value| -> Value {
        writeln!(input, "{command}").unwrap();
        serde_json::from_str(&output.next().unwrap().unwrap()).unwrap()
    };

    let entry = |id: &str| json!({"key": id, "track": {"id": id}});
    let album = |first: &str, last: &str| json!({"op": "album", "label": "album", "entries": [entry(first), entry(last)]});

    let initial = send(album("a", "b"));
    assert_eq!(initial["entries"], json!([entry("a"), entry("b")]));
    let pick = json!({"op": "enqueue", "entry": entry("pick")});
    let queued = send(pick.clone());
    assert_eq!(
        queued["entries"],
        json!([entry("a"), entry("pick"), entry("b")])
    );
    assert_eq!(send(pick), queued);
    assert_eq!(send(json!({"op": "unknown"}))["error"], "invalid command");
    let switched = send(album("c", "d"));
    assert_eq!(
        switched["entries"],
        json!([entry("c"), entry("pick"), entry("d")])
    );
    assert_eq!(switched["index"], 0);
    let cleared = send(json!({"op": "clearPicks"}));
    assert_eq!(cleared["entries"], json!([entry("c"), entry("d")]));
    drop(input);
    assert!(worker.wait().unwrap().success());
}
