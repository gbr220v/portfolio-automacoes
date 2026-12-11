// Catálogo atacado (Loja A) — menu, carrosséis e busca (sem bibliotecas)
(() => {
  const corpo = document.body;
  const $ = (s, el = document) => el.querySelector(s);

  // ---------- menu ----------
  const abreMenu = () => corpo.classList.add("menu-aberto");
  const fechaMenu = () => corpo.classList.remove("menu-aberto");
  $(".abre-menu")?.addEventListener("click", abreMenu);
  $(".fecha-menu")?.addEventListener("click", fechaMenu);
  $(".veu")?.addEventListener("click", fechaMenu);

  // ---------- topo transparente enquanto a capa está na tela ----------
  const topo = $(".topo");
  const capa = $(".capa");
  if (capa) {
    const ajusta = () => topo.classList.toggle("transp", scrollY < capa.offsetHeight - 56);
    ajusta();
    addEventListener("scroll", ajusta, { passive: true });
    $(".desce")?.addEventListener("click", () => scrollTo({ top: capa.offsetHeight - (innerWidth < 1280 ? 56 : 0), behavior: "smooth" }));
  }

  // ---------- carrosséis ----------
  const carrega = (car) => car.querySelectorAll("img[data-src]").forEach((i) => {
    i.srcset = i.dataset.srcset;
    i.src = i.dataset.src;
    i.removeAttribute("data-srcset");
    i.removeAttribute("data-src");
  });
  const vigia = "IntersectionObserver" in window
    ? new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { carrega(e.target); vigia.unobserve(e.target); } }), { rootMargin: "400px 0px" })
    : null;
  document.querySelectorAll(".car").forEach((car) => {
    const trilho = $(".trilho", car);
    const pontos = [...car.querySelectorAll(".pontos button")];
    const total = trilho.children.length;
    vigia ? vigia.observe(car) : carrega(car);
    const atual = () => Math.round(trilho.scrollLeft / trilho.clientWidth);
    const vai = (i) => { carrega(car); trilho.scrollTo({ left: ((i + total) % total) * trilho.clientWidth, behavior: "smooth" }); };
    trilho.addEventListener("scroll", () => { const i = atual(); pontos.forEach((p, j) => p.classList.toggle("on", j === i)); }, { passive: true });
    pontos.forEach((p, j) => p.addEventListener("click", () => vai(j)));
    $(".ant", car)?.addEventListener("click", () => vai(atual() - 1));
    $(".prox", car)?.addEventListener("click", () => vai(atual() + 1));
    if (car.dataset.auto) setInterval(() => { if (!document.hidden) vai(atual() + 1); }, Math.max(3000, +car.dataset.auto));
  });

  // ---------- busca ----------
  const caixa = $(".busca");
  const campo = $("input", caixa);
  const lista = $(".busca-res", caixa);
  const norm = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  let indice = null;
  function filtra() {
    if (!indice) return;
    const termos = norm(campo.value.trim()).split(/\s+/).filter(Boolean);
    if (!termos.length) { lista.innerHTML = ""; return; }
    const achados = indice.filter((x) => termos.every((t) => x.n.includes(t))).slice(0, 80);
    lista.innerHTML = achados.length
      ? achados.map((x) => `<li><a href="${x.u}"><small>${esc(x.p)}</small>${esc(x.t)}</a></li>`).join("")
      : '<li class="nada">Nenhum resultado</li>';
  }
  function abreBusca() {
    caixa.hidden = false;
    campo.focus();
    if (!indice) fetch("/busca.json").then((r) => r.json()).then((d) => { indice = d.map((x) => ({ ...x, n: norm(`${x.t} ${x.p}`) })); filtra(); });
  }
  const fechaBusca = () => { caixa.hidden = true; };
  $(".abre-busca")?.addEventListener("click", abreBusca);
  $(".fecha-busca")?.addEventListener("click", fechaBusca);
  campo.addEventListener("input", filtra);
  lista.addEventListener("click", (e) => { if (e.target.closest("a")) fechaBusca(); });

  addEventListener("keydown", (e) => { if (e.key === "Escape") { fechaMenu(); fechaBusca(); } });
})();
