import json
from typing import Any

import yaml
from yaml.nodes import MappingNode, ScalarNode


def update_config_section(source: str, name: str, values: dict[str, Any]) -> str:
    """Set `values` in the `name` section of nao_config.yaml text, keeping its comments and other keys."""
    block = yaml.safe_dump({name: values}, sort_keys=False)
    root = yaml.compose(source)
    if root is None:
        separator = "" if not source or source.endswith("\n") else "\n"
        return f"{source}{separator}{block}"
    if not isinstance(root, MappingNode):
        raise ValueError("nao_config.yaml must contain a top-level mapping.")

    sections = [(key, value) for key, value in root.value if isinstance(key, ScalarNode) and key.value == name]
    if not sections:
        separator = "" if source.endswith("\n") else "\n"
        return f"{source}{separator}{block}"
    if len(sections) > 1:
        raise ValueError(f"nao_config.yaml contains multiple {name} sections.")

    _, section = sections[0]
    if not isinstance(section, MappingNode):
        replacement = json.dumps(values, ensure_ascii=False)
        if section.start_mark.index == section.end_mark.index:
            replacement = f" {replacement}"
        return f"{source[: section.start_mark.index]}{replacement}{source[section.end_mark.index :]}"

    edits: list[tuple[int, int, str]] = []
    existing: set[str] = set()
    for key, value in section.value:
        if not isinstance(key, ScalarNode) or key.value not in values:
            continue
        if key.value in existing:
            raise ValueError(f"nao_config.yaml contains duplicate {name}.{key.value} values.")
        existing.add(key.value)
        start, end = value.start_mark.index, value.end_mark.index
        replacement = json.dumps(values[key.value], ensure_ascii=False)
        if start == end:
            replacement = f" {replacement}"
        edits.append((start, end, replacement))

    missing = {key: value for key, value in values.items() if key not in existing}
    if missing and section.flow_style:
        insertion = source.index("{", section.start_mark.index, section.end_mark.index) + 1
        entries = json.dumps(missing, ensure_ascii=False)[1:-1]
        edits.append((insertion, insertion, entries + (", " if section.value else " ")))
    elif missing:
        end = section.end_mark
        insertion = end.index - end.column
        separator = ""
        if source[insertion : end.index].strip():
            insertion = end.index
            separator = "\n"
        indent = " " * section.value[0][0].start_mark.column
        addition = "".join(
            f"{indent}{key}: {json.dumps(value, ensure_ascii=False)}\n" for key, value in missing.items()
        )
        edits.insert(0, (insertion, insertion, separator + addition))

    for start, end, replacement in sorted(edits, key=lambda edit: edit[:2], reverse=True):
        source = f"{source[:start]}{replacement}{source[end:]}"
    return source
