"""Read TMDL (Tabular Model Definition Language), the text format Power BI semantic models are exported in."""

import re
from dataclasses import dataclass

NAME = r"'(?:[^']|'')*'"
# An object line, with `=` when a DAX or M expression defines it: `measure 'Net Revenue' = ...`, `column amount`.
TMDL_OBJECT = re.compile(rf"(measure|column|partition|hierarchy|relationship)\s+({NAME}|[^\s=]+)\s*(=)?")
TABLE_LINE = re.compile(rf"^table\s+({NAME}|\S+)", re.MULTILINE)
PROPERTY = re.compile(r"^(\w+)(?::\s*(.*))?$")
MARKDOWN_FENCE = "```tmdl\n"


@dataclass(frozen=True)
class TmdlObject:
    kind: str
    name: str
    description: str
    calculated: bool
    text: str


def tmdl_objects(tmdl: str) -> list[TmdlObject]:
    """Each measure, column, partition, hierarchy and relationship of a TMDL file, with the lines indented under it."""
    lines = tmdl.splitlines()
    objects = []
    description: list[str] = []
    index = 0
    while index < len(lines):
        stripped = lines[index].strip()
        if stripped.startswith("///"):
            description.append(stripped.removeprefix("///").strip())
            index += 1
            continue
        match = TMDL_OBJECT.match(stripped)
        if not match:
            description = []
            index += 1
            continue
        end = block_end(lines, index)
        kind, name, equals = match.groups()
        text = "\n".join(lines[index:end]).rstrip()
        objects.append(TmdlObject(kind, unquote_name(name), " ".join(description), equals is not None, text))
        description = []
        index = end
    return objects


def table_name(tmdl: str) -> str | None:
    match = TABLE_LINE.search(tmdl)
    return unquote_name(match.group(1)) if match else None


def object_expression(item: TmdlObject) -> str:
    """The DAX of a measure or calculated column, without the properties that follow it."""
    lines = item.text.splitlines()
    match = TMDL_OBJECT.match(lines[0].strip())
    inline = lines[0].strip()[match.end() :].strip() if match else ""
    if inline == "```":
        body = lines[1:]
        end = next((index for index, line in enumerate(body) if line.strip() == "```"), len(body))
        return "\n".join(body[:end]).strip()
    expression_indent = 3 * indentation(lines[0])
    body = []
    for line in lines[1:]:
        if line.strip() and indentation(line) < expression_indent:
            break
        body.append(line)
    return "\n".join([inline, *body]).strip()


def object_properties(item: TmdlObject) -> dict[str, str]:
    """The `key: value` lines of an object. A flag such as `isHidden` has no value and reads as `true`."""
    lines = item.text.splitlines()
    property_indent = 2 * indentation(lines[0]) or 1
    properties = {}
    for line in lines[1:]:
        match = PROPERTY.match(line.strip())
        if match and indentation(line) == property_indent:
            properties[match.group(1)] = match.group(2) if match.group(2) is not None else "true"
    return properties


def tmdl_from_markdown(markdown: str) -> str:
    """The TMDL that `nao sync` wrapped in a markdown code block."""
    start = markdown.find(MARKDOWN_FENCE)
    end = markdown.rfind("\n```")
    return markdown[start + len(MARKDOWN_FENCE) : end] if start >= 0 and end > start else ""


def block_end(lines: list[str], start: int) -> int:
    indent = indentation(lines[start])
    end = start + 1
    while end < len(lines) and (not lines[end].strip() or indentation(lines[end]) > indent):
        end += 1
    return end


def indentation(line: str) -> int:
    return len(line) - len(line.lstrip())


def unquote_name(name: str) -> str:
    return name[1:-1].replace("''", "'") if name.startswith("'") else name
