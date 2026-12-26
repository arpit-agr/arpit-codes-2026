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
};
