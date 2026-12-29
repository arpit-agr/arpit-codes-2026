// Every template in this folder is a case study. Its file name is the `slug` of
// the project in src/_data/projects.js that it belongs to.
const projectOf = (data) =>
	data.projects.find(({ slug }) => slug === data.page.fileSlug);

export default {
	layout: "case-study.njk",
	pageClass: "case-study",
	eleventyComputed: {
		project: projectOf,
		title: (data) => `${projectOf(data)?.title}: a case study`,
	},
	// Stops the build when the front matter lacks something case-study.njk shows.
	eleventyDataSchema(data) {
		for (const field of [
			"description",
			"lede",
			"type",
			"role",
			"year",
			"stack",
		]) {
			if (!data[field]) throw new Error(`\`${field}\` is missing`);
		}
		const { scores, pages } = data.lighthouse ?? {};
		const valid = (score) =>
			Number.isInteger(score) && score >= 0 && score <= 100;
		if (scores?.length !== 4 || !scores.every(valid) || !pages) {
			throw new Error(
				"`lighthouse` needs `scores` (performance, accessibility, best practices, SEO: the lowest of every run, 0 to 100) and the `pages` they were measured on",
			);
		}
		// projects.js says these too, for the homepage, so they have to agree.
		const { personal, proof } = projectOf(data);
		if (personal && /client/i.test(data.type)) {
			throw new Error("`type` says client, but projects.js says `personal`");
		}
		const lowest = Math.min(...scores);
		for (const point of proof) {
			const claimed = point.match(/Lighthouse (\d+)/)?.[1];
			if (claimed && Number(claimed) !== lowest) {
				throw new Error(
					`projects.js says "${point}", but the lowest score is ${lowest}`,
				);
			}
		}
	},
};
