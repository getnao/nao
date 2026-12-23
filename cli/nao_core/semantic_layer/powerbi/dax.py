"""Parse DAX, the formula language of Power BI, into a small syntax tree. Anything unknown is refused, never skipped."""

from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass, fields

from .errors import UnsupportedDax

TOKEN = re.compile(
    r"""
    (?P<skip>\s+|//[^\n]*|--[^\n]*|/\*.*?\*/)
  | (?P<text>"(?:[^"]|"")*")
  | (?P<number>\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\.\d+)
  | (?P<table>'(?:[^']|'')+')
  | (?P<bracket>\[(?:[^\]]|\]\])+\])
  | (?P<word>[^\W\d][\w.]*)
  | (?P<symbol><>|<=|>=|==|&&|\|\||[-+*/&=<>(){},])
    """,
    re.VERBOSE | re.DOTALL,
)
COMPARISONS = {"=", "==", "<>", "<", "<=", ">", ">="}
END = ("end", "")


@dataclass(frozen=True)
class Node:
    pass


@dataclass(frozen=True)
class Number(Node):
    value: str


@dataclass(frozen=True)
class Text(Node):
    value: str


@dataclass(frozen=True)
class Boolean(Node):
    value: bool


@dataclass(frozen=True)
class Column(Node):
    table: str
    name: str


@dataclass(frozen=True)
class Bracket(Node):
    """`[Name]` alone: a measure, or a column of the current row's table."""

    name: str


@dataclass(frozen=True)
class Name(Node):
    """A word alone: a variable or a table."""

    name: str


@dataclass(frozen=True)
class Table(Node):
    name: str


@dataclass(frozen=True)
class Call(Node):
    function: str
    arguments: tuple[Node, ...]


@dataclass(frozen=True)
class Binary(Node):
    operator: str
    left: Node
    right: Node


@dataclass(frozen=True)
class Not(Node):
    operand: Node


@dataclass(frozen=True)
class Negative(Node):
    operand: Node


@dataclass(frozen=True)
class Members(Node):
    values: tuple[Node, ...]


@dataclass(frozen=True)
class Variables(Node):
    definitions: tuple[tuple[str, Node], ...]
    result: Node


def parse_dax(dax: str) -> Node:
    return _Parser(_tokenize(dax)).parse()


def walk(node: Node) -> Iterator[Node]:
    yield node
    for field in fields(node):
        yield from _walk_value(getattr(node, field.name))


def _walk_value(value: object) -> Iterator[Node]:
    if isinstance(value, Node):
        yield from walk(value)
    elif isinstance(value, tuple):
        for item in value:
            yield from _walk_value(item)


def _tokenize(dax: str) -> list[tuple[str, str]]:
    tokens = []
    position = 0
    while position < len(dax):
        match = TOKEN.match(dax, position)
        if match is None or match.lastgroup is None:
            raise UnsupportedDax(f"it uses `{dax[position]}`, which nao cannot read")
        if match.lastgroup != "skip":
            tokens.append((match.lastgroup, match.group()))
        position = match.end()
    return tokens


class _Parser:
    """A recursive descent parser with one method per precedence level, loosest first."""

    def __init__(self, tokens: list[tuple[str, str]]) -> None:
        self._tokens = tokens
        self._position = 0

    def parse(self) -> Node:
        node = self._expression()
        if self._peek() != END:
            raise UnsupportedDax(f"nao cannot read it from `{self._peek()[1]}`")
        return node

    def _expression(self) -> Node:
        if not self._is_word("VAR"):
            return self._or()
        definitions = []
        while self._accept_word("VAR"):
            kind, name = self._next()
            if kind != "word":
                raise UnsupportedDax(f"`{name}` is not a variable name")
            self._expect("=")
            definitions.append((name.casefold(), self._expression()))
        if not self._accept_word("RETURN"):
            raise UnsupportedDax("a VAR has no RETURN")
        return Variables(tuple(definitions), self._expression())

    def _or(self) -> Node:
        node = self._and()
        while self._accept("||"):
            node = Binary("||", node, self._and())
        return node

    def _and(self) -> Node:
        node = self._not()
        while self._accept("&&"):
            node = Binary("&&", node, self._not())
        return node

    def _not(self) -> Node:
        return Not(self._not()) if self._accept_word("NOT") else self._comparison()

    def _comparison(self) -> Node:
        node = self._concatenation()
        while True:
            kind, value = self._peek()
            if kind == "symbol" and value in COMPARISONS:
                self._next()
                node = Binary(value, node, self._concatenation())
            elif self._accept_word("IN"):
                node = Binary("IN", node, self._concatenation())
            else:
                return node

    def _concatenation(self) -> Node:
        node = self._sum()
        while self._accept("&"):
            node = Binary("&", node, self._sum())
        return node

    def _sum(self) -> Node:
        node = self._product()
        while (symbol := self._accept("+", "-")) is not None:
            node = Binary(symbol, node, self._product())
        return node

    def _product(self) -> Node:
        node = self._sign()
        while (symbol := self._accept("*", "/")) is not None:
            node = Binary(symbol, node, self._sign())
        return node

    def _sign(self) -> Node:
        if self._accept("-"):
            return Negative(self._sign())
        if self._accept("+"):
            return self._sign()
        return self._primary()

    def _primary(self) -> Node:
        kind, value = self._next()
        if kind == "number":
            return Number(value)
        if kind == "text":
            return Text(value[1:-1].replace('""', '"'))
        if kind == "bracket":
            return Bracket(_bracket_name(value))
        if kind == "table":
            return self._table(value[1:-1].replace("''", "'"), Table)
        if kind == "word":
            return self._word(value)
        if value == "(":
            node = self._expression()
            self._expect(")")
            return node
        if value == "{":
            return Members(self._list_until("}"))
        raise UnsupportedDax(f"nao cannot read it from `{value}`" if value else "the formula is incomplete")

    def _word(self, word: str) -> Node:
        if self._accept("("):
            arguments = self._list_until(")")
            if word.upper() in ("TRUE", "FALSE") and not arguments:
                return Boolean(word.upper() == "TRUE")
            return Call(word.upper(), arguments)
        if word.upper() in ("TRUE", "FALSE"):
            return Boolean(word.upper() == "TRUE")
        return self._table(word, Name)

    def _table(self, name: str, alone: type[Table] | type[Name]) -> Node:
        if self._peek()[0] == "bracket":
            return Column(name, _bracket_name(self._next()[1]))
        return alone(name)

    def _list_until(self, closing: str) -> tuple[Node, ...]:
        if self._accept(closing):
            return ()
        items = [self._expression()]
        while self._accept(","):
            items.append(self._expression())
        self._expect(closing)
        return tuple(items)

    def _peek(self) -> tuple[str, str]:
        return self._tokens[self._position] if self._position < len(self._tokens) else END

    def _next(self) -> tuple[str, str]:
        token = self._peek()
        self._position += 1
        return token

    def _accept(self, *symbols: str) -> str | None:
        kind, value = self._peek()
        if kind != "symbol" or value not in symbols:
            return None
        self._position += 1
        return value

    def _expect(self, symbol: str) -> None:
        if not self._accept(symbol):
            raise UnsupportedDax(f"nao expected `{symbol}` before `{self._peek()[1] or 'the end'}`")

    def _is_word(self, word: str) -> bool:
        kind, value = self._peek()
        return kind == "word" and value.upper() == word

    def _accept_word(self, word: str) -> bool:
        if not self._is_word(word):
            return False
        self._position += 1
        return True


def _bracket_name(token: str) -> str:
    return token[1:-1].replace("]]", "]")
