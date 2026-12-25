import { BookOpen, ShieldCheck } from "lucide-react";

export function MethodologyFooter() {
  return (
    <footer className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:p-6 space-y-5">
      <div className="flex items-center gap-2 text-slate-900">
        <BookOpen className="h-4 w-4 text-slate-600" aria-hidden="true" />
        <h2 className="text-sm font-bold">Metode, datakilder og privatliv</h2>
      </div>

      <div className="grid grid-cols-1 gap-5 text-xs text-slate-600 md:grid-cols-2 lg:grid-cols-4 leading-relaxed">
        <div className="space-y-1.5">
          <h3 className="font-semibold text-slate-900">Datakilder &amp; licenser</h3>
          <ul className="space-y-1.5 list-disc list-inside">
            <li>
              <strong>Energi Data Service:</strong> Kilde: Energinet (
              <a
                href="https://www.energidataservice.dk"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-blue-700 underline hover:text-blue-900"
              >
                energidataservice.dk
              </a>
              ,{" "}
              <a
                href="https://creativecommons.org/licenses/by/4.0/"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-blue-700 underline hover:text-blue-900"
              >
                CC BY 4.0
              </a>
              ). <code>Elspotprices</code> (til 30.&nbsp;sep.&nbsp;2025),{" "}
              <code>DayAheadPrices</code> (fra 1.&nbsp;okt.&nbsp;2025) og{" "}
              <code>DatahubPricelist</code> (2026- og 2027-nettariffer). I det indlejrede snapshot
              er 15-minutters priser midlet til timeværdier og lagret som heltal (×&nbsp;10.000).
              Energinet har ikke godkendt eller sponsoreret siden.
            </li>
            <li>
              <strong>Eloverblik DataHub:</strong> Dit faktiske timeforbrug samt dit målepunkts
              nettariffer og netabonnement via officiel læseadgang på{" "}
              <a
                href="https://www.eloverblik.dk"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-blue-700 underline hover:text-blue-900"
              >
                eloverblik.dk
              </a>{" "}
              eller lokal filupload (op til 4&nbsp;års historik tilbage til 2020).
            </li>
            <li>
              <strong>Strømligning API:</strong> Aktuelle danske elaftaler fra{" "}
              <a
                href="https://stromligning.dk"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-blue-700 underline hover:text-blue-900"
              >
                stromligning.dk
              </a>{" "}
              under{" "}
              <a
                href="https://creativecommons.org/licenses/by-nc/4.0/"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-blue-700 underline hover:text-blue-900"
              >
                CC BY-NC 4.0
              </a>{" "}
              (udelukkende ikke-kommerciel brug). Introrabatter udelades af fast sammenligning, og
              ekstreme prisafvigere frasorteres.
            </li>
          </ul>
        </div>

        <div className="space-y-1.5">
          <h3 className="font-semibold text-slate-900">
            Elafgift &amp; Energinet (inkl. / ekskl. moms)
          </h3>
          <p className="text-slate-600">Elafgift:</p>
          <ul className="space-y-0.5 tabular-nums">
            <li>2024: 95,1&nbsp;øre/kWh (76,1&nbsp;øre ekskl. moms)</li>
            <li>2025: 90,0&nbsp;øre/kWh (72,0&nbsp;øre ekskl. moms)</li>
            <li className="font-semibold text-emerald-800">
              2026–2027: 1,0&nbsp;øre/kWh (0,8&nbsp;øre ekskl. moms – EU-minimum)
            </li>
            <li>2028+: 90,0&nbsp;øre/kWh (72,0&nbsp;øre ekskl. moms, antagelse)</li>
          </ul>
          <p className="pt-1 text-slate-600 tabular-nums">
            Energinet (ekskl. moms): 2024:&nbsp;12,5&nbsp;øre + 15,00&nbsp;kr./md. ·
            2025:&nbsp;13,5&nbsp;øre + 15,17&nbsp;kr./md. · 2026:&nbsp;11,5&nbsp;øre +
            15,58&nbsp;kr./md. · 2027:&nbsp;10,5&nbsp;øre/kWh + 15,83&nbsp;kr./md. (
            <code>41004</code> systemabonnement; 2028+ antagelse).
          </p>
        </div>

        <div className="space-y-1.5">
          <h3 className="font-semibold text-slate-900">Sammenligningsgrundlag</h3>
          <p>
            Alle beregninger sammenligner variabel og fast pris på de præcis samme forbrugstimer.
            Nettarif (2026- og 2027-C-tariffer fra <code>DatahubPricelist</code> inkl. kogespids
            kl.&nbsp;17–21 og TREFORs vinter-lavlast kl.&nbsp;03–06 fra 2027 – eller målepunktets
            egne Eloverblik-tariffer), Energinet og elafgift er identiske på begge sider og
            påvirker derfor ikke kr.-forskellen.
          </p>
          <p>
            <strong>Bemærk om fastpris og binding:</strong> Private elkunder kan i Danmark højst
            bindes i 6&nbsp;mdr. (forbrugeraftaleloven §&nbsp;28). En fastprisaftale kan dog stadig
            have en fastlåst prisperiode længere end bindingen. »Markedssnit Fastpris« er et
            historisk estimat (kvartalsvis referencepris), der ikke er et rigtigt tilbud.
          </p>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 font-semibold text-slate-900">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
            <h3>Privatliv &amp; forbehold</h3>
          </div>
          <p>
            Uploadede filer indlæses 100&nbsp;% lokalt i din browser og forlader aldrig din enhed.
            Eloverblik-nøgler og forbrugsdata sendes via sidens proxy til Eloverblik; indhold og
            nøgler gemmes og logges ikke – kun tekniske driftsdata (endepunkt, statuskode og
            svartid) registreres kortvarigt til fejlfinding. Den kortvarige adgangstoken gemmes kun
            i browserfanens session.
          </p>
          <p className="text-slate-600">
            Prognosen er scenariebaseret – ikke finansiel rådgivning.
          </p>
        </div>
      </div>
    </footer>
  );
}
