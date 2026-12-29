// Every file in this folder is a project with a card on the homepage, in the
// order of its `order`. A project without a case study has `permalink: false`
// and `layout: false`.
const TYPES = ["Personal project", "Self-initiated", "Client project"];

export default {
	layout: "case-study.njk",
	pageClass: "case-study",
	eleventyComputed: {
		title: ({ name }) => `${name}: a case study`,
	},
	// Stops the build when the front matter lacks something the card
	// (project-card.njk) or the case study (case-study.njk) shows.
	eleventyDataSchema(data) {
		const hasCaseStudy = data.permalink !== false;
		for (const field of [
			"order",
			"name",
			"summary",
			"website",
			"thumbnail",
			...(hasCaseStudy
				? [
						"proof",
						"repo",
						"thumbnailAlt",
						"description",
						"lede",
						"type",
						"role",
						"year",
						"stack",
					]
				: []),
		]) {
			if (!data[field]) throw new Error(`\`${field}\` is missing`);
		}
		if (!hasCaseStudy) return;

		if (!TYPES.includes(data.type)) {
			throw new Error(`\`type\` has to be one of: ${TYPES.join(", ")}`);
		}
		const { scores, pages } = data.lighthouse ?? {};
		const valid = (score) =>
			Number.isInteger(score) && score >= 0 && score <= 100;
		if (scores?.length !== 4 || !scores.every(valid) || !pages) {
			throw new Error(
				"`lighthouse` needs `scores` (performance, accessibility, best practices, SEO: the lowest of every run, 0 to 100) and the `pages` they were measured on",
			);
		}
		const lowest = Math.min(...scores);
		for (const point of data.proof) {
			const claimed = point.match(/Lighthouse (\d+)/)?.[1];
			if (claimed && Number(claimed) !== lowest) {
				throw new Error(
					`\`proof\` says "${point}", but the lowest score is ${lowest}`,
				);
			}
		}
	},
};
