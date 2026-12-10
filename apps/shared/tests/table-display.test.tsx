import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { TableDisplay } from '../src/table-display';

const ROWS = [{ facture: 'FC-1', date: '2026-01-23', montant: 66666.66, annee: 2026 }];

function renderTable(numberLocale?: string, rawNumberColumns?: ReadonlySet<string>): string {
	return renderToStaticMarkup(
		<TableDisplay
			data={ROWS}
			numberLocale={numberLocale}
			rawNumberColumns={rawNumberColumns}
			renderPagination={() => null}
		/>,
	).replace(/\s/g, ' ');
}

describe('TableDisplay number locale', () => {
	it.each([
		{ numberLocale: undefined, amount: '>66666.66<', year: '>2026<' },
		{ numberLocale: 'en-US', amount: '>66,666.66<', year: '>2,026<' },
		{ numberLocale: 'fr-FR', amount: '>66 666,66<', year: '>2 026<' },
	])('shows the amount as $amount for $numberLocale', ({ numberLocale, amount, year }) => {
		const markup = renderTable(numberLocale);

		expect(markup).toContain(amount);
		expect(markup).toContain(year);
	});

	it('keeps text values untouched', () => {
		expect(renderTable('fr-FR')).toContain('>FC-1<');
	});
});

describe('TableDisplay raw number columns', () => {
	it('shows the columns set to none as stored and formats the others', () => {
		const markup = renderTable('fr-FR', new Set(['annee']));

		expect(markup).toContain('>2026<');
		expect(markup).toContain('>66 666,66<');
	});
});
