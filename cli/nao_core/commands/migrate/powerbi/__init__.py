from cyclopts import App

from .configure import configure
from .migrate_powerbi import powerbi as run

powerbi = App(name="powerbi")
powerbi.default(run)
powerbi.command(configure)
