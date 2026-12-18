from cyclopts import App

from . import metabase, powerbi, tableau

migrate = App(name="migrate")
migrate.command(metabase.metabase)
migrate.command(powerbi.powerbi)
migrate.command(tableau.tableau)
