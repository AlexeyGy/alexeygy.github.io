//--- function definitions ---//
function generateFooter() {
  document.addEventListener("DOMContentLoaded", function () {
    fetch("/footer.html")
      .then((response) => response.text())
      .then((data) => {
        const footerEl = document.getElementById("footer-placeholder");
        if (!footerEl) return;
        footerEl.innerHTML = data;
        const yearEl = document.getElementById("copyright-year");
        if (yearEl) {
          yearEl.textContent = String(new Date().getFullYear());
        }
      });
  });
}

function setupThemeToggle() {
  const toggleBtn = document.getElementById("theme-toggle");
  if (!toggleBtn) return;

  const updateAriaLabel = (isLight) => {
    toggleBtn.setAttribute(
      "aria-label",
      isLight ? "Switch to dark mode" : "Switch to light mode"
    );
  };

  const isInitialLight = localStorage.getItem("theme") === "light";
  if (isInitialLight) {
    document.documentElement.setAttribute("data-theme", "light");
  }
  updateAriaLabel(isInitialLight);

  toggleBtn.addEventListener("click", () => {
    const nextIsLight =
      document.documentElement.getAttribute("data-theme") !== "light";
    if (nextIsLight) {
      document.documentElement.setAttribute("data-theme", "light");
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
    localStorage.setItem("theme", nextIsLight ? "light" : "dark");
    updateAriaLabel(nextIsLight);
  });
}

function generateHeader() {
  document.addEventListener("DOMContentLoaded", function () {
    fetch("/menu.html")
      .then((response) => response.text())
      .then((data) => {
        document.getElementById("nav-placeholder").innerHTML = data;
        setupThemeToggle();
      });
  });
}

//--- function usage ---//
generateHeader();
generateFooter();
