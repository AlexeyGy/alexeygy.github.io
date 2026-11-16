import { marked } from "marked";
import * as fs from "fs/promises";
import { glob } from "glob";
import * as path from "path";
import { fileURLToPath } from "url";
const { JSDOM } = await import("jsdom");

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const resolvePath = (...segments) => path.join(rootDir, ...segments);

// --- Setup ---
const postsDir = resolvePath("posts");
const OUTPUT_FILENAME = resolvePath("blog.html");

const FIRST_TITLE_REGEX = /^#\s+(.*)/m;
const DATE_PREFIX_REGEX = /^(\d{4}-\d{2}-\d{2})\b/;

async function getPageTemplate(allPostsHtml, title = "Blog") {
  const template = await fs.readFile(resolvePath("blog_template.html"), "utf-8");
  const dom = new JSDOM(template).window.document;
  dom.querySelector("main").innerHTML = allPostsHtml;
  dom.querySelector("title").textContent = title;
  return "<!DOCTYPE html>\n" + dom.documentElement.outerHTML;
}

async function buildSite() {
  console.log("Starting server-side build for blog...");

  await fs.rm(resolvePath("blog"), { recursive: true, force: true });
  await fs.mkdir(resolvePath("blog"), { recursive: true });

  const mdFiles = glob.sync(`${postsDir}/*.md`);
  if (mdFiles.length === 0) {
    console.log("No md files found. Exiting.");
    return;
  }

  const posts = [];
  for (const file of mdFiles) {
    const slug = path.basename(file, ".md");
    const markdown = await fs.readFile(file, "utf-8");
    const titleMatch = markdown.match(FIRST_TITLE_REGEX);
    const title = titleMatch ? titleMatch[1].trim() : slug;
    const dateMatch = title.match(DATE_PREFIX_REGEX);
    const date = dateMatch ? dateMatch[1] : "";
    posts.push({ file, slug, markdown, title, date });
  }

  // Sort newest posts first
  posts.sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));

  const postLinks = [];
  for (const post of posts) {
    console.log(`Processing: ${post.file}`);
    const htmlContent = marked.parse(post.markdown);

    await fs.mkdir(resolvePath("blog", post.slug), { recursive: true });
    await fs.writeFile(
      resolvePath("blog", post.slug, "index.html"),
      await getPageTemplate(htmlContent, post.title)
    );

    postLinks.push(
      `        <a class="blog-post-link" href="/blog/${post.slug}/">${post.title}</a>`
    );
  }

  const finalHtml = await getPageTemplate(
    `<h1>Blog</h1>\n${postLinks.join("\n")}\n`
  );

  await fs.writeFile(OUTPUT_FILENAME, finalHtml);
  console.log(`All posts compiled into: ${OUTPUT_FILENAME}`);
}

buildSite();
