"""Find the warehouse table behind a Power BI table, from the Power Query (M) steps that load it."""

import re
from dataclasses import dataclass, field, replace

from .errors import UnsupportedDax
from .tmdl import TmdlObject, indentation

# Power Query connectors → the nao database type that reaches the same warehouse.
CONNECTORS = {
    "Sql.Database": ("mssql", "fabric"),
    "Sql.Databases": ("mssql", "fabric"),
    "Snowflake.Databases": ("snowflake",),
    "GoogleBigQuery.Database": ("bigquery",),
    "Databricks.Catalogs": ("databricks",),
    "Databricks.Contents": ("databricks",),
    "PostgreSQL.Database": ("postgres",),
    "AmazonRedshift.Database": ("redshift",),
}
# These name the database in the connection itself, as their second argument.
SINGLE_DATABASE_CONNECTORS = {"Sql.Database", "PostgreSQL.Database", "AmazonRedshift.Database"}
FABRIC_TYPES = ("fabric",)

STEP_NAME = r'(?:#"(?:[^"]|"")+"|[A-Za-z_][\w.]*)'
M_TEXT = r'"(?:[^"]|"")*"'
STEP = re.compile(rf"^({STEP_NAME})\s*=\s*(.+)$", re.DOTALL)
CONNECTION = re.compile(r"^([A-Za-z]+\.[A-Za-z]+)\s*\((.*)\)$", re.DOTALL)
NAVIGATION = re.compile(rf"^({STEP_NAME})\s*\{{\s*\[(.*?)\]\s*\}}\s*\[Data\]$", re.DOTALL)
NAVIGATION_KEY = re.compile(rf"(Name|Schema|Item|Kind)\s*=\s*({M_TEXT})")
STEP_FUNCTION = re.compile(rf"^(Table\.\w+)\s*\(\s*({STEP_NAME})\s*,(.*)\)$", re.DOTALL)
RENAME = re.compile(rf"\{{\s*({M_TEXT})\s*,\s*({M_TEXT})\s*\}}")
# These steps drop columns and keep every row, so the warehouse table still gives the same numbers.
COLUMN_SELECTIONS = {"Table.SelectColumns", "Table.RemoveColumns"}
TOKEN = re.compile(rf"{M_TEXT}|//[^\n]*|/\*.*?\*/|[()\[\]{{}},]|[^\"()\[\]{{}},/]+|/", re.DOTALL)


@dataclass(frozen=True)
class WarehouseTable:
    path: tuple[str, ...]
    database_types: tuple[str, ...]
    # Power BI column name → warehouse column name, for columns renamed while loading.
    renames: dict[str, str] = field(default_factory=dict)

    def column(self, source_column: str) -> str:
        return self.renames.get(source_column, source_column)


def warehouse_table(partitions: list[TmdlObject]) -> WarehouseTable:
    if len(partitions) != 1:
        raise UnsupportedDax("the table is loaded from several partitions" if partitions else "the table has no source")
    partition = partitions[0]
    header = partition.text.splitlines()[0]
    if header.rstrip().endswith("= entity"):
        return _entity_table(partition.text)
    if not header.rstrip().endswith("= m"):
        raise UnsupportedDax("the table is calculated in Power BI and is not in the warehouse")
    return _m_table(_m_source(partition.text))


def _entity_table(text: str) -> WarehouseTable:
    names = dict(re.findall(r"^\s*(entityName|schemaName):\s*(.+?)\s*$", text, re.MULTILINE))
    if "entityName" not in names:
        raise UnsupportedDax("the table's source has no entity name")
    return WarehouseTable((names.get("schemaName", "dbo"), names["entityName"]), FABRIC_TYPES)


def _m_source(text: str) -> str:
    lines = text.splitlines()
    for index, line in enumerate(lines):
        if match := re.match(r"\s*source\s*=\s*(.*)$", line):
            body = [match.group(1)]
            for following in lines[index + 1 :]:
                if following.strip() and indentation(following) <= indentation(line):
                    break
                body.append(following)
            return "\n".join(body).strip().strip("`").strip()
    raise UnsupportedDax("the table has no Power Query source")


def _m_table(script: str) -> WarehouseTable:
    match = re.match(r"^let\s+(.*)\sin\s+(\S.*?)$", _without_comments(script).strip(), re.DOTALL)
    if match is None:
        raise UnsupportedDax("the table's Power Query source has no simple `let ... in` steps")
    steps = {}
    for text in _split_steps(match.group(1)):
        step = STEP.match(text.strip())
        if step is None:
            raise UnsupportedDax("nao cannot read a Power Query step of the table's source")
        steps[step.group(1)] = step.group(2).strip()
    table = _resolve(match.group(2).strip(), steps)
    if len(table.path) not in (2, 3) or (len(table.path) == 2 and not _names_a_schema_and_table(table)):
        raise UnsupportedDax("the table's Power Query source does not point at one warehouse table")
    return table


def _names_a_schema_and_table(table: WarehouseTable) -> bool:
    return any(kind in table.database_types for kind in ("mssql", "fabric", "postgres", "redshift"))


def _resolve(name: str, steps: dict[str, str]) -> WarehouseTable:
    if name not in steps:
        raise UnsupportedDax(f"nao cannot follow the Power Query step `{name}`")
    expression = steps[name]
    remaining = {key: value for key, value in steps.items() if key != name}

    if navigation := NAVIGATION.match(expression):
        table = _resolve(navigation.group(1), remaining)
        keys = _navigation_keys(navigation.group(2))
        names = [keys[key] for key in ("Name", "Schema", "Item") if key in keys]
        return replace(table, path=(*table.path, *names))

    if step := STEP_FUNCTION.match(expression):
        function, previous, arguments = step.groups()
        if function in COLUMN_SELECTIONS:
            return _resolve(previous, remaining)
        if function == "Table.RenameColumns":
            table = _resolve(previous, remaining)
            renames = {_text(new): table.column(_text(old)) for old, new in RENAME.findall(arguments)}
            return replace(table, renames={**table.renames, **renames})
        raise UnsupportedDax(f"Power Query changes the table with `{function}` before Power BI reads it")

    connection = CONNECTION.match(expression)
    if connection is None or connection.group(1) not in CONNECTORS:
        raise UnsupportedDax(f"nao cannot match the Power Query source `{expression[:60]}` to a warehouse table")
    connector, arguments = connection.groups()
    if "Query" in arguments:
        raise UnsupportedDax("the table is loaded from a custom SQL query")
    return WarehouseTable(_connection_database(connector, arguments), CONNECTORS[connector])


def _navigation_keys(text: str) -> dict[str, str]:
    keys = {}
    for part in _split_steps(text):
        key = NAVIGATION_KEY.fullmatch(part.strip())
        if key is None:
            raise UnsupportedDax("the table's Power Query source picks its table with a parameter")
        keys[key.group(1)] = _text(key.group(2))
    return keys


def _connection_database(connector: str, arguments: str) -> tuple[str, ...]:
    if connector not in SINGLE_DATABASE_CONNECTORS:
        return ()
    values = [value.strip() for value in _split_steps(arguments)]
    is_literal = len(values) > 1 and re.fullmatch(M_TEXT, values[1])
    return (_text(values[1]),) if is_literal else ()


def _without_comments(script: str) -> str:
    return "".join(token for token in TOKEN.findall(script) if not token.startswith(("//", "/*")))


def _split_steps(text: str) -> list[str]:
    """Split on the commas that are outside every bracket and text value."""
    parts = [""]
    depth = 0
    for token in TOKEN.findall(text):
        if token in ("(", "[", "{"):
            depth += 1
        elif token in (")", "]", "}"):
            depth -= 1
        if token == "," and depth == 0:
            parts.append("")
        else:
            parts[-1] += token
    return parts


def _text(literal: str) -> str:
    return literal[1:-1].replace('""', '"')
