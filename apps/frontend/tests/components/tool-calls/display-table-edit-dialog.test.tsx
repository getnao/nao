// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Children } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';
import type { ColumnConditionalFormats } from '@nao/shared/conditional-formatting';
import { TableFormatEditDialog } from '@/components/tool-calls/display-table-edit-dialog';

vi.mock('@/components/ui/select', () => ({
	Select: ({
		value,
		onValueChange,
		children,
	}: {
		value: string;
		onValueChange: (value: string) => void;
		children: ReactNode;
	}) => {
		const [trigger, content] = Children.toArray(children) as ReactElement<{
			'aria-label'?: string;
			children: ReactNode;
		}>[];
		return (
			<select
				aria-label={trigger.props['aria-label'] ?? 'Rule kind'}
				value={value}
				onChange={(event) => onValueChange(event.target.value)}
			>
				{content.props.children}
			</select>
		);
	},
	SelectTrigger: () => null,
	SelectValue: () => null,
	SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
	SelectItem: ({ children, value }: { children: ReactNode; value: string }) => (
		<option value={value}>{children}</option>
	),
}));

const DATA = [{ annee: 2026, montant: 66666.66, statut: 'VALIDEE' }];

function renderDialog(formats: ColumnConditionalFormats = {}) {
	const onSave = vi.fn(async () => {});
	render(
		<TableFormatEditDialog
			open
			onOpenChange={() => {}}
			columns={['annee', 'montant', 'statut']}
			data={DATA}
			formats={formats}
			onSave={onSave}
		/>,
	);
	return onSave;
}

async function save(onSave: ReturnType<typeof vi.fn>): Promise<ColumnConditionalFormats> {
	fireEvent.click(screen.getByRole('button', { name: 'Save' }));
	await waitFor(() => expect(onSave).toHaveBeenCalled());
	return onSave.mock.calls[0][0];
}

describe('TableFormatEditDialog number format', () => {
	afterEach(cleanup);

	it('offers a number format on numeric columns only', () => {
		renderDialog();

		expect(screen.getByLabelText('Number format for annee')).toBeTruthy();
		expect(screen.getByLabelText('Number format for montant')).toBeTruthy();
		expect(screen.queryByLabelText('Number format for statut')).toBeNull();
	});

	it('follows the project locale by default', () => {
		renderDialog();

		expect((screen.getByLabelText('Number format for annee') as HTMLSelectElement).value).toBe('default');
	});

	it('stores a colourless rule when only the number format is set to none', async () => {
		const onSave = renderDialog();

		fireEvent.change(screen.getByLabelText('Number format for annee'), { target: { value: 'none' } });

		expect(await save(onSave)).toEqual({ annee: { type: 'plain', number_format: 'none' } });
	});

	it('removes the entry when a plain rule goes back to the default format', async () => {
		const onSave = renderDialog({ annee: { type: 'plain', number_format: 'none' } });

		fireEvent.change(screen.getByLabelText('Number format for annee'), { target: { value: 'default' } });

		expect(await save(onSave)).toEqual({});
	});

	it('keeps the colour rule when its number format goes back to the default', async () => {
		const onSave = renderDialog({ montant: { type: 'color-scale', number_format: 'none' } });

		fireEvent.change(screen.getByLabelText('Number format for montant'), { target: { value: 'default' } });

		expect(await save(onSave)).toEqual({ montant: { type: 'color-scale' } });
	});

	it('keeps the number format when the colour rule changes', async () => {
		const onSave = renderDialog({ annee: { type: 'plain', number_format: 'none' } });

		fireEvent.change(screen.getAllByLabelText('Rule kind')[0], { target: { value: 'threshold' } });

		expect(await save(onSave)).toMatchObject({ annee: { type: 'threshold', number_format: 'none' } });
	});

	it('keeps a plain rule with its number format when the colour rule is cleared', async () => {
		const onSave = renderDialog({ montant: { type: 'color-scale', number_format: 'none' } });

		fireEvent.change(screen.getAllByLabelText('Rule kind')[1], { target: { value: 'none' } });

		expect(await save(onSave)).toEqual({ montant: { type: 'plain', number_format: 'none' } });
	});
});
