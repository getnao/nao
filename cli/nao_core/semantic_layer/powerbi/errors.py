from nao_core.semantic_layer.metricflow import SemanticQueryError


class UnsupportedDax(SemanticQueryError):
    """nao cannot translate this without risking a wrong number. The message completes "refused because ..."."""
