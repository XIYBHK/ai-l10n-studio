use crate::formats::po::PoFormat;
use crate::services::po_parser::{PODocument, POEntry, POParser};
use std::collections::BTreeMap;
use std::fs;
use tempfile::tempdir;

#[test]
fn multiline_bom_and_escape_semantics_survive_overwrite() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("multiline.po");
    let text = concat!(
        "\u{feff}",
        r#"msgid ""
msgstr ""
"Language: ja\n"
"Content-Type: text/plain; charset=UTF-8\n"

msgctxt "menu"
msgid " leading "
"line\n"
"trailing \"quote\"\\"
msgstr " 改行\n"
"末尾 "
"#
    );
    fs::write(&path, text).unwrap();
    let parser = POParser::new().unwrap();
    let doc = parser.parse_file(&path).unwrap();
    assert_eq!(doc.entries[0].msgid, " leading line\ntrailing \"quote\"\\");
    assert_eq!(doc.entries[0].msgstr, " 改行\n末尾 ");
    parser.write_file(&path, &doc).unwrap();
    let reparsed = parser.parse_file(&path).unwrap();
    assert_eq!(reparsed.entries[0].msgid, doc.entries[0].msgid);
    assert_eq!(reparsed.entries[0].msgstr, doc.entries[0].msgstr);
    assert_eq!(reparsed.metadata, doc.metadata);
}

#[test]
fn incompatible_declared_encoding_cannot_replace_existing_document() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("original.po");
    fs::write(&path, "original").unwrap();
    let mut doc = PODocument::default();
    doc.metadata.insert(
        "Content-Type".into(),
        "text/plain; charset=ISO-8859-1".into(),
    );
    assert!(POParser::new().unwrap().write_file(&path, &doc).is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), "original");
}

#[test]
fn rejects_incompatible_repeated_content_type_before_read_or_replacement() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("messages.po");
    let prefix = "Content-Type: text/plain; charset=UTF-8\n";
    let invalid = "Content-Type: text/plain; charset=ISO-8859-1\n";
    let valid = "msgid \"\"\nmsgstr \"Content-Type: text/plain; charset=UTF-8\\n\"\n\nmsgid \"term\"\nmsgstr \"before\"\n";
    let malformed = valid.replace(
        "UTF-8\\n",
        "UTF-8\\nContent-Type: text/plain; charset=ISO-8859-1\\n",
    );
    let parser = POParser::new().unwrap();
    fs::write(&path, &malformed).unwrap();
    assert!(
        parser
            .parse_file(&path)
            .unwrap_err()
            .to_string()
            .contains("ISO-8859-1")
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), malformed);

    fs::write(&path, valid).unwrap();
    let mut doc = parser.parse_file(&path).unwrap();
    doc.po_layout.as_mut().unwrap().header_text = Some(format!("{prefix}{invalid}"));
    doc.entries[0].msgstr = "after".into();
    assert!(
        parser
            .write_file(&path, &doc)
            .unwrap_err()
            .to_string()
            .contains("ISO-8859-1")
    );
    assert_eq!(fs::read_to_string(path).unwrap(), valid);
}

#[test]
fn parses_and_roundtrips_rich_po() {
    let dir = tempdir().unwrap();
    let input = dir.path().join("input.po");
    let output = dir.path().join("output.po");
    fs::write(&input, "# Header\nmsgid \"\"\nmsgstr \"\"\n\"Language: zh\\n\"\n\n# translator\n#. extracted\n#: src/a.rs:7\n#, fuzzy, c-format\n#| msgctxt \"old ctx\"\n#| msgid \"old\"\nmsgctxt \"ctx\"\nmsgid \"Hello \\\"world\\\"\\\\\"\nmsgid_plural \"Hello worlds\"\nmsgstr[0] \"你好\"\nmsgstr[1] \"你好们\"\n\n#~ msgid \"old\"\n#~ msgstr \"旧\"\n").unwrap();
    let parser = POParser::new().unwrap();
    let mut document = parser.parse_file(&input).unwrap();
    assert_eq!(document.metadata.get("Language"), Some(&"zh".to_string()));
    assert_eq!(document.entries.len(), 2);
    assert_eq!(document.entries[0].msgctxt, "ctx");
    assert_eq!(document.entries[0].msgstr_plural, vec!["你好", "你好们"]);
    assert!(document.entries[0].flags.contains(&"fuzzy".to_string()));
    assert!(document.entries[1].obsolete);
    document.disk_base = Some(parser.write_file(&output, &document).unwrap());
    let mut reparsed = parser.parse_file(&output).unwrap();
    // Serialization may change physical layout, but not entry semantics.
    for entry in document
        .entries
        .iter_mut()
        .chain(reparsed.entries.iter_mut())
    {
        entry.line_start = 0;
    }
    assert_eq!(document, reparsed);
}

#[test]
fn keeps_vertical_tab_form_feed_and_literal_backslashes_in_po_strings() {
    let input = concat!(
        "#| msgid \"Old\\vname\"\n",
        "msgctxt \"Category\\fName\"\n",
        "msgid \"Open\\vfile\"\n",
        "msgstr \"Page\\fbreak\"\n",
        "\" \\\\v \\\\f\"\n\n",
        "msgid \"Other\"\n",
        "msgstr \"\u{11}\u{12}\"\n",
    );
    let original = PoFormat::parse_document(input).unwrap();
    let entry = &original.entries[0];
    assert_eq!(entry.previous_msgid.as_deref(), Some("Old\u{b}name"));
    assert_eq!(entry.msgctxt, "Category\u{c}Name");
    assert_eq!(entry.msgid, "Open\u{b}file");
    assert_eq!(entry.msgstr, "Page\u{c}break \\v \\f");
    assert_eq!(original.entries[1].msgstr, "\u{11}\u{12}");

    let output = PoFormat::serialize_document(&original).unwrap();
    assert!(output.contains("msgid \"Open\\vfile\""));
    assert!(output.contains("msgstr \"Page\\fbreak \\\\v \\\\f\""));
    let reopened = PoFormat::parse_document(&output).unwrap();
    assert_eq!(reopened.entries[0].msgid, entry.msgid);
    assert_eq!(reopened.entries[0].msgstr, entry.msgstr);
    assert_eq!(reopened.entries[1].msgstr, "\u{11}\u{12}");
}

#[test]
fn preserves_gnu_style_source_references_with_spaces() {
    let input = concat!(
        "msgid \"\"\n",
        "msgstr \"Language: en\\n\"\n\n",
        "#: Source/Plain.cpp:12 \u{2068}Source/UI Files/Menu.cpp\u{2069}:42\n",
        "#: \u{2068}Source/No Line.cpp\u{2069}\n",
        "msgid \"Open\"\n",
        "msgstr \"Open\"\n\n",
        "#: Source/Other.cpp:8\n",
        "msgid \"Close\"\n",
        "msgstr \"Close\"\n",
    );
    let original = PoFormat::parse_document(input).unwrap();
    let expected = vec![
        ("Source/Plain.cpp".into(), "12".into()),
        ("Source/UI Files/Menu.cpp".into(), "42".into()),
        ("Source/No Line.cpp".into(), String::new()),
    ];
    assert_eq!(original.entries[0].occurrences, expected);
    let output = PoFormat::serialize_document(&original).unwrap();
    assert!(output.contains("#: \u{2068}Source/UI Files/Menu.cpp\u{2069}:42\n"));
    assert!(output.contains("#: \u{2068}Source/No Line.cpp\u{2069}\n"));
    let reopened = PoFormat::parse_document(&output).unwrap();
    assert_eq!(reopened.entries[0].occurrences, expected);
    assert_eq!(
        reopened.entries[1].occurrences,
        original.entries[1].occurrences
    );
}

#[test]
fn writer_preserves_long_comments_previous_plural_and_trailing_spaces() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("rich.po");
    let mut doc = PODocument::default();
    doc.entries.push(POEntry {
        msgid: " item ".into(),
        msgid_plural: Some(" items ".into()),
        msgstr_plural: vec![" one \n ".into(), " many \t".into()],
        comments: vec!["extracted comment ".repeat(30).trim_end().into()],
        translator_comments: "translator comment ".repeat(30).trim_end().into(),
        previous_msgid_plural: Some("previous items".into()),
        previous_msgid: Some("previous item".into()),
        occurrences: vec![("very_long_source_name_".repeat(10), "42".into())],
        ..Default::default()
    });
    let parser = POParser::new().unwrap();
    parser.write_file(&path, &doc).unwrap();
    let mut actual = parser.parse_file(&path).unwrap();
    actual.entries[0].line_start = 0;
    assert_eq!(actual.entries, doc.entries);
    assert!(
        fs::read_to_string(path)
            .unwrap()
            .contains("#| msgid_plural \"previous items\"")
    );
}

#[test]
fn rejects_invalid_utf8_and_invalid_po() {
    let dir = tempdir().unwrap();
    let invalid_utf8 = dir.path().join("invalid-utf8.po");
    fs::write(&invalid_utf8, [0xff, 0xfe]).unwrap();
    assert!(POParser::new().unwrap().parse_file(invalid_utf8).is_err());
    let invalid_po = dir.path().join("invalid.po");
    fs::write(&invalid_po, "msgid \\\"unterminated\n").unwrap();
    assert!(POParser::new().unwrap().parse_file(invalid_po).is_err());
}

#[test]
fn atomic_write_keeps_original_when_parent_is_missing() {
    let dir = tempdir().unwrap();
    let target = dir.path().join("original.po");
    fs::write(&target, b"original").unwrap();
    let doc = PODocument {
        header: None,
        metadata: BTreeMap::new(),
        metadata_is_fuzzy: false,
        entries: vec![POEntry {
            msgid: "changed".into(),
            ..Default::default()
        }],
        ..Default::default()
    };
    assert!(
        POParser::new()
            .unwrap()
            .write_file(dir.path().join("missing").join("x.po"), &doc)
            .is_err()
    );
    assert_eq!(fs::read(&target).unwrap(), b"original");
}

#[test]
fn preserves_absent_and_explicit_empty_context_for_identical_msgids() {
    use crate::formats::po::PoFormat;

    let input = "msgid \"same\"\nmsgstr \"first\"\n\nmsgctxt \"\"\nmsgid \"same\"\nmsgstr \"second\"\n\nmsgctxt \"menu\"\nmsgid \"\"\n\"_joined\"\nmsgstr \"third\"\n";
    let mut doc = PoFormat::parse_document(input).unwrap();
    assert_eq!(doc.entries[0].empty_msgctxt, None);
    assert_eq!(doc.entries[1].empty_msgctxt, Some(true));
    assert_eq!(doc.entries[2].msgid, "_joined");
    doc.entries[0].msgstr = "edited".into();
    let ipc: PODocument = serde_json::from_value(serde_json::to_value(&doc).unwrap()).unwrap();
    let output = PoFormat::serialize_document(&ipc).unwrap();
    assert_eq!(output.matches("msgctxt \"\"").count(), 1);
    assert!(
        output.starts_with("msgid \"same\"\nmsgstr \"edited\"\n\nmsgctxt \"\"\nmsgid \"same\"")
    );
    let entries = PoFormat::parse_document(&output).unwrap().entries;
    assert_eq!(entries.len(), 3);
    assert_eq!(entries[0].empty_msgctxt, None);
    assert_eq!(entries[1].empty_msgctxt, Some(true));
    assert_eq!(entries[1].msgstr, "second");
    assert_eq!(entries[2].msgctxt, "menu");
}

#[test]
fn preserves_header_flags_and_ordered_repeated_fields_when_editing_a_translation() {
    use crate::formats::po::PoFormat;

    let header = "X-Feature: first\\nLanguage: fr\\nX-Feature: second\\nX-Other: last\\n";
    for (flags, fuzzy) in [("no-wrap", false), ("no-wrap, fuzzy, c-format", true)] {
        let input = format!(
            "# Catalog\n#, {flags}\nmsgid \"\"\nmsgstr \"{header}\"\n\nmsgid \"term\"\nmsgstr \"before\"\n"
        );
        let mut doc = PoFormat::parse_document(&input).unwrap();
        assert_eq!(doc.metadata_is_fuzzy, fuzzy);
        doc.entries[0].msgstr = "after".into();
        let output = PoFormat::serialize_document(&doc).unwrap();
        assert_eq!(output, input.replace("\"before\"", "\"after\""));
        let mut reparsed = PoFormat::parse_document(&output).unwrap();
        assert_eq!(reparsed.metadata_is_fuzzy, fuzzy);
        reparsed.metadata.insert("Language".into(), "de".into());
        reparsed.metadata_is_fuzzy = false;
        let changed = PoFormat::serialize_document(&reparsed).unwrap();
        assert!(changed.contains(&header.replace("Language: fr", "Language: de")));
        assert!(changed.contains("#, no-wrap"));
        assert!(!changed.contains("fuzzy"));
    }
}

#[test]
fn preserves_physical_lines_for_repeated_header_fields_after_an_ipc_roundtrip() {
    use crate::formats::po::PoFormat;

    let input = concat!(
        "\u{feff}#, no-wrap\r\nmsgid \"\"\r\nmsgstr \"\"\r\n",
        "\"X-Feature:  first\\n\"\r\n \r\n\t\"Language: fr\\n\"\r\n",
        "\"X-Feature: second\\n\"\r\n\r\nmsgid \"term\"\r\nmsgstr \"before\"\r\n"
    );
    let parsed = PoFormat::parse_document(input).unwrap();
    let mut doc: PODocument =
        serde_json::from_value(serde_json::to_value(parsed).unwrap()).unwrap();
    doc.entries[0].msgstr = "after".into();
    assert_eq!(
        PoFormat::serialize_document(&doc).unwrap(),
        input.replace("\"before\"", "\"after\"")
    );
    doc.metadata.insert("Language".into(), "de".into());
    let updated = PoFormat::serialize_document(&doc).unwrap();
    assert!(
        updated.contains(
            "\"X-Feature:  first\\n\"\r\n\"Language: de\\n\"\r\n\"X-Feature: second\\n\""
        )
    );
    assert_eq!(
        PoFormat::parse_document(&updated).unwrap().metadata["Language"],
        "de"
    );
}

#[test]
fn retains_previous_fields_and_continuations_of_obsolete_entries() {
    use crate::formats::po::PoFormat;

    let input = r#"msgid "current"
msgstr "before"

#~| msgid_plural "prior terms"
#~| msgctxt "old "
#~| "context"
#~| msgid "prior\n"
#~| "\"term\""
#~ msgctxt ""
#~ msgid "retired"
#~ msgid_plural "retired terms"
#~ msgstr[0] "one"
#~ msgstr[1] "several"
#~ msgstr[2] "many"
"#;
    let spaced = input
        .replace("#~| msgctxt", "#~|\tmsgctxt")
        .replace("#~| msgid ", "#~|   msgid  ")
        .replace("#~| msgid_plural", "#~| \t msgid_plural")
        .replace("#~| \"", "#~|\t  \"");
    let mut doc = PoFormat::parse_document(&spaced).unwrap();
    let mut canonical = PoFormat::parse_document(input).unwrap();
    let history = |text: &str| -> Vec<String> {
        text.lines()
            .filter(|line| line.starts_with("#~|"))
            .map(str::to_owned)
            .collect()
    };
    assert_eq!(
        canonical.entries[1].obsolete_history.as_ref(),
        Some(&history(input))
    );
    canonical.entries[1].obsolete_history = Some(history(&spaced));
    assert_eq!(doc, canonical);
    let obsolete = &doc.entries[1];
    assert!(obsolete.obsolete);
    assert_eq!(obsolete.previous_msgctxt.as_deref(), Some("old context"));
    assert_eq!(obsolete.previous_msgid.as_deref(), Some("prior\n\"term\""));
    assert_eq!(
        obsolete.previous_msgid_plural.as_deref(),
        Some("prior terms")
    );
    assert_eq!(obsolete.msgstr_plural, ["one", "several", "many"]);
    doc.entries[0].msgstr = "changed".into();
    let ipc: PODocument = serde_json::from_value(serde_json::to_value(&doc).unwrap()).unwrap();
    let output = PoFormat::serialize_document(&ipc).unwrap();
    assert_eq!(output, spaced.replace("\"before\"", "\"changed\""));
    let reparsed = PoFormat::parse_document(&output).unwrap();
    assert_eq!(reparsed.entries[0].msgstr, "changed");
    assert_eq!(reparsed.entries[1], doc.entries[1]);
    doc.entries[1].previous_msgid = Some("new historical source".into());
    let edited = PoFormat::serialize_document(&doc).unwrap();
    assert!(edited.contains("#~| msgid \"new historical source\""));
    assert_eq!(
        PoFormat::parse_document(&edited).unwrap().entries[1]
            .previous_msgid
            .as_deref(),
        Some("new historical source")
    );
}

#[test]
fn rejects_invalid_preserved_source_lines_before_replacing_a_file() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("preserved.po");
    let input = "msgid \"\"\nmsgstr \"\"\n\"X: one\\n\"\n\"X: two\\n\"\n\n#~| msgid \"prior\"\n#~ msgid \"old\"\n#~ msgstr \"past\"\n";
    fs::write(&path, input).unwrap();
    let parser = POParser::new().unwrap();
    let mut doc = parser.parse_file(&path).unwrap();
    let lines = doc
        .po_layout
        .as_mut()
        .unwrap()
        .header_lines
        .as_mut()
        .unwrap();
    lines.push("unexpected directive".into());
    assert!(parser.write_file(&path, &doc).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), input);
    let mut doc = parser.parse_file(&path).unwrap();
    doc.entries[0]
        .obsolete_history
        .as_mut()
        .unwrap()
        .push("#~| \"ok\"\nunexpected".into());
    assert!(parser.write_file(&path, &doc).is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), input);
}

#[test]
fn rejects_duplicate_previous_fields_even_when_the_last_matches_the_entry() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("obsolete.po");
    let input = "#~| msgid \"prior\"\n#~ msgid \"old\"\n#~ msgstr \"past\"\n";
    let first = "#~| msgid \"invalid\\q\"";
    fs::write(&path, input).unwrap();
    let parser = POParser::new().unwrap();
    let mut doc = parser.parse_file(&path).unwrap();
    doc.entries[0]
        .obsolete_history
        .as_mut()
        .unwrap()
        .insert(0, first.into());
    assert!(
        parser
            .write_file(&path, &doc)
            .unwrap_err()
            .to_string()
            .contains("重复")
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), input);
    fs::write(&path, format!("{first}\n{input}")).unwrap();
    assert!(
        parser
            .parse_file(path)
            .unwrap_err()
            .to_string()
            .contains("第 2 行包含重复")
    );
}

#[test]
fn reports_the_physical_line_for_malformed_obsolete_previous_fields() {
    use crate::formats::po::PoFormat;

    for previous in [
        "#~| msgctxt x",
        "#~| msgid \"",
        "#~| msgid_plural 截断\"",
        "#~|   \"unclosed",
        "#~| msgid \"escaped closing\\\"",
        "#~|\u{a0}msgid \"prior\"",
        "#~| msgid\u{a0}\"prior\"",
        "#~| msgid \u{a0}\"prior\"",
    ] {
        let input = format!(
            "msgid \"keep\"\r\nmsgstr \"current\"\r\n{previous}\r\n#~ msgid \"old\"\r\n#~ msgstr \"value\"\r\n"
        );
        let error = PoFormat::parse_document(&input).unwrap_err();
        assert!(error.to_string().contains("第 3 行的 #~|"), "{error}");
    }
}

#[test]
fn rejects_empty_bom_comment_and_metadata_only_documents() {
    use crate::formats::po::PoFormat;

    for input in [
        "",
        "\u{feff}",
        " \r\n\t",
        "# comment only\n",
        "msgid \"\"\nmsgstr \"Language: fr\\n\"\n",
    ] {
        let error = PoFormat::parse_document(input).unwrap_err();
        assert!(error.to_string().contains("没有有效翻译条目"), "{error}");
    }
}

#[test]
fn preserves_po_bom_and_line_endings_without_adding_a_header() {
    use crate::formats::po::PoFormat;

    for bom in ["", "\u{feff}"] {
        for newline in ["\n", "\r\n"] {
            let input = format!("{bom}msgid \"source\"{newline}msgstr \"old\"{newline}");
            let mut doc = PoFormat::parse_document(&input).unwrap();
            doc.entries[0].msgstr = "new".into();
            let output = PoFormat::serialize_document(&doc).unwrap();
            assert_eq!(output, input.replace("\"old\"", "\"new\""));
            assert_eq!(PoFormat::parse_document(&output).unwrap(), doc);
            doc.metadata.insert("Language".into(), "fr".into());
            let target = PoFormat::serialize_document(&doc).unwrap();
            assert!(target.starts_with(&format!(
                "{bom}msgid \"\"{newline}msgstr \"Language: fr\\n\"{newline}"
            )));
        }
    }
}
