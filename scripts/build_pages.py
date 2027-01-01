"""Build the public QueviFlow walkthrough from the app's landing assets."""

from html import escape
import json
import os
from pathlib import Path
import re
import shutil
from string import Template
import sys
from urllib.parse import urlencode, urlsplit


DESKTOP_VERSION = "0.5.4"


def replace_section(html: str, name: str, markup: str) -> str:
    pattern = rf"<!-- {name}:start -->.*?<!-- {name}:end -->"
    result, replaced = re.subn(pattern, lambda _: markup.strip(), html, flags=re.DOTALL)
    if replaced != 1:
        raise ValueError(f"Expected one {name} section in the landing template")
    return result


def build(destination: Path, repository_url: str) -> None:
    root = Path(__file__).resolve().parents[1]
    public = root / "apps" / "web" / "public"
    landing = public / "landing"

    offer_html = None
    offer_link = ""
    privacy_link = ""
    support_href = ""
    support_link = ""
    seller_json = os.getenv("QUEVIFLOW_PUBLIC_SELLER_CONTACTS", "").strip()
    if seller_json:
        seller = json.loads(seller_json)
        fields = ("full_name", "inn", "email")
        contacts = {field: seller[field].strip() for field in fields}
        if not all(contacts.values()):
            raise ValueError("All seller contact fields are required for the public offer")
        template = Template((root / "scripts" / "queviflow_offer.html").read_text(encoding="utf-8"))
        offer_html = template.substitute({key: escape(value) for key, value in contacts.items()})
        offer_link = '<a href="offer.html" data-en="Terms and seller details (RU)">Оферта и&nbsp;реквизиты</a>'
        privacy_link = '<a href="offer.html#privacy" data-en="Privacy policy (RU)">Политика конфиденциальности</a>'
        support_href = escape(f"mailto:{contacts['email']}", quote=True)
        support_link = f'<a href="{support_href}" data-en="Support">Поддержка</a>'

    html = (landing / "index.html").read_text(encoding="utf-8")
    checkout_origin = os.getenv("QUEVIFLOW_BILLING_ORIGIN", "").strip().rstrip("/")
    if checkout_origin:
        parsed = urlsplit(checkout_origin)
        if (parsed.scheme != "https" or not parsed.hostname
                or not parsed.hostname.endswith(".queviflow.ru")
                or checkout_origin != f"https://{parsed.hostname}"):
            raise ValueError("The checkout must use a dedicated HTTPS subdomain of queviflow.ru")
        if offer_html is None:
            raise ValueError("The public offer is required before enabling checkout")
        for period in ("month", "year"):
            link = f"{checkout_origin}/buy?{urlencode({'period': period})}"
            marker = f'name="billing-period" value="{period}"'
            html = html.replace(marker, f'{marker} data-checkout="{escape(link, quote=True)}"', 1)
        html = replace_section(html, "public-plus-action", """
        <button type="button" class="m-btn" id="pr-order-open" aria-haspopup="dialog" data-plus-goal="plus_checkout_open"><span class="m-btn__label" data-en="Buy Plus">Оплатить тариф</span></button>
        """)
        html = html.replace(
            '<a id="pr-order-pay"',
            f'<p>{offer_link} · {privacy_link}</p>\n'
            f'      <p><a href="{support_href}" data-en="Having trouble paying? Contact support.">'
            'Проблемы с&nbsp;оплатой? Напишите в&nbsp;поддержку.</a></p>\n'
            '      <a id="pr-order-pay"',
            1,
        )
    elif support_href:
        plus_contact = f"{support_href}?{urlencode({'subject': 'QueviFlow Plus'})}"
        html = replace_section(html, "public-plus-action", f"""
        <p data-en="Online payment is currently unavailable.">Онлайн-оплата пока недоступна.</p>
        <a class="m-btn" href="{plus_contact}" data-plus-goal="plus_contact"><span class="m-btn__label" data-en="Ask about Plus access">Узнать о подключении Plus</span></a>
        """)
    installer = f"{repository_url}/releases/download/v{DESKTOP_VERSION}/QueviFlow-{DESKTOP_VERSION}"
    def download_url(suffix: str, platform: str) -> str:
        return escape(f"{installer}{suffix}?{urlencode({'utm_source': 'queviflow_site', 'utm_medium': 'referral', 'utm_campaign': 'desktop_download', 'utm_content': platform})}", quote=True)
    html = replace_section(html, "public-install-heading", """
    <div class="m-notch"><h2 class="m-text-2"><span data-en="Install">Установите</span><br><span data-en="QueviFlow">QueviFlow</span></h2></div>
    """)
    html = replace_section(html, "public-install", f"""
    <div class="ct-downloads">
      <p class="ct-lead m-text-5" data-en="Download QueviFlow for your computer. The app opens in its own window and lets you work on tasks offline.">Скачайте QueviFlow для&nbsp;своего компьютера. Приложение открывается в&nbsp;отдельном окне и&nbsp;позволяет работать с&nbsp;задачами без&nbsp;интернета.</p>
      <div class="ct-platforms">
        <a class="m-btn" data-download="windows" href="{download_url('-win-x64.exe', 'windows')}" aria-label="Скачать для&nbsp;Windows (x64)" data-en-label="Download for Windows (x64)"><span class="m-btn__label">Windows (x64)</span></a>
        <a class="m-btn" data-download="mac_arm64" href="{download_url('-mac-arm64.dmg', 'mac_arm64')}" aria-label="Скачать для&nbsp;macOS (Apple Silicon)" data-en-label="Download for macOS (Apple Silicon)"><span class="m-btn__label">macOS · Apple Silicon</span></a>
        <a class="m-btn" data-download="mac_x64" href="{download_url('-mac-x64.dmg', 'mac_x64')}" aria-label="Скачать для&nbsp;macOS (Intel)" data-en-label="Download for macOS (Intel)"><span class="m-btn__label">macOS · Intel</span></a>
      </div>
    </div>
    """)
    html = replace_section(html, "public-install-links", f"""
    <nav class="ct-install-links" aria-label="Материалы для&nbsp;установки" data-en-label="Installation resources">
      <a href="{repository_url}/blob/main/docs/INSTALL.ru.md#настольное-приложение" data-en-href="{repository_url}/blob/main/docs/INSTALL.md#desktop-app">
        <span data-en="Installation guide">Инструкция по&nbsp;установке</span><span aria-hidden="true">↗</span>
      </a>
      <a data-download="zip" href="{download_url('.zip', 'zip')}"><span data-en="Docker Compose bundle">Архив для&nbsp;Docker Compose</span><span aria-hidden="true">↓</span></a>
    </nav>
    """)
    html = replace_section(html, "public-footer", f"""
    <nav aria-label="Нижняя навигация" data-en-label="Footer navigation">
      <a href="#main" data-en="Back to top">Наверх</a>
      <a href="#pricing" data-en="Pricing">Тарифы</a>
      <a href="#contact" data-en="Install QueviFlow">Установите QueviFlow</a>
      {support_link}
      {offer_link}
      {privacy_link}
    </nav>
    """)
    html = html.replace("</head>", """<style>
      #contact .ct-body:has(.ct-downloads) { align-items: start; }
      #contact .ct-downloads { display: grid; width: min(100%, 28rem); gap: 16px; }
      #contact .ct-downloads .ct-lead { width: 100%; max-width: none; text-align: justify; text-wrap: pretty; }
      #contact .ct-platforms { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
      #contact .ct-platforms .m-btn { background: var(--color-4); color: var(--color-1); }
      #contact .ct-platforms .m-btn:nth-child(2) { background: var(--color-2); }
      #contact .ct-platforms .m-btn:nth-child(3) { background: var(--color-1); color: var(--color-3); }
      #contact .ct-install-links { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 16px; }
      #contact .ct-install-links a {
        display: flex; justify-content: space-between; align-items: baseline; gap: 8px;
        border-top: 1px solid currentColor; padding-block: 10px 0;
        text-decoration: none; font-size: .875rem;
      }
      #contact .ct-install-links a:hover span:first-child { text-decoration: underline; text-underline-offset: .2em; }
      @media (min-width: 1024px) {
        #contact .ct-body:has(.ct-downloads) .ct-side { translate: var(--ct-notch-run) 0; }
      }
      @media (max-width: 460px) {
        #contact .ct-install-links { grid-template-columns: 1fr; row-gap: 8px; }
      }
    </style></head>""", 1)
    html = html.replace("../queflow-mark.png", "queflow-mark.png")
    html = html.replace('href="../auth?mode=signup"', 'href="#contact"')
    html = html.replace('href="../auth"', 'href="#contact"')
    html = html.replace('data-en="Sign in">Войти', 'data-en="Install">Установить')
    if "../auth" in html or "localhost" in html:
        raise ValueError("The public landing still links to a local app route")

    metrica_id = os.getenv("QUEVIFLOW_METRICA_ID", "").strip()
    if metrica_id:
        if not metrica_id.isascii() or not metrica_id.isdigit() or int(metrica_id) <= 0:
            raise ValueError("QUEVIFLOW_METRICA_ID must be a positive counter ID")
        html = html.replace("</body>", f'<script src="download-analytics.js" data-counter="{metrica_id}" defer></script>\n</body>', 1)

    destination.mkdir(parents=True, exist_ok=True)
    for asset in landing.iterdir():
        if asset.is_file() and asset.name != "index.html":
            shutil.copyfile(asset, destination / asset.name)
    shutil.copyfile(public / "queflow-mark.png", destination / "queflow-mark.png")
    shutil.copyfile(root / "LICENSE", destination / "LICENSE.txt")
    (destination / "index.html").write_text(html, encoding="utf-8")
    if offer_html is not None:
        (destination / "offer.html").write_text(offer_html, encoding="utf-8")
    (destination / ".nojekyll").touch()


if __name__ == "__main__":
    build(Path(sys.argv[1]), sys.argv[2].rstrip("/"))
