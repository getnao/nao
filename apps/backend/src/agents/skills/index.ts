import { dbtChartsSkill, findDbtChartsPage } from './dbt-charts.skill';
import { excelSkill } from './excel.skill';
import { inlinePageSkill } from './inline-page.skill';
import { pdfSkill } from './pdf.skill';
import { storyKitSkill } from './story-kit.skill';
import type { InternalSkill } from './types';

export { dbtChartsSkill } from './dbt-charts.skill';
export { inlinePageSkill } from './inline-page.skill';
export { storyKitSkill } from './story-kit.skill';
export type { InternalSkill, SkillCapabilities } from './types';

const INTERNAL_SKILLS: InternalSkill[] = [excelSkill, pdfSkill, storyKitSkill, inlinePageSkill, dbtChartsSkill];

/** Catalogued in the system prompt so the agent knows what it can load, and when. */
export const listInternalSkills = (): InternalSkill[] => {
	return INTERNAL_SKILLS;
};

export const findInternalSkill = (name: string): InternalSkill | undefined => {
	const normalizedName = name.trim().toLowerCase();
	return INTERNAL_SKILLS.find((skill) => skill.name === normalizedName) ?? findDbtChartsPage(normalizedName);
};

export const internalSkillNames = (): string[] => {
	return INTERNAL_SKILLS.map((skill) => skill.name);
};
