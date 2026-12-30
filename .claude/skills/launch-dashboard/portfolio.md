# Getting a portfolio in

MF Compass reads Zerodha Console exports. It never logs in to Zerodha or any broker: the person
downloads the files and uploads them on the Portfolio page. The files stay on this computer, in
`data/`.

## From Zerodha Console (console.zerodha.com)
- **Holdings** (units and average cost today): Console → Portfolio → Holdings → Mutual funds →
  download the XLSX.
- **Tradebook** (every buy and sell; it makes XIRR and the tax dates exact): Console → Reports →
  Tradebook → segment MF → pick dates from the first purchase → download.
  - If Console limits the date range, download several pieces and upload them all. Repeated trades
    are skipped.
- Upload both on the Portfolio page (Upload Console export). XLSX and CSV both work; the old .xls
  format doesn't.
- Each holdings upload becomes a dated snapshot. Upload a fresh one whenever they want current
  numbers.

## No Zerodha account, or just exploring
- **Sample book:** a made-up portfolio to try every page.
- **Draft book:** type in funds and amounts by hand, bought at the real price on the date they give.
- Market, Compare and Simulate don't need a portfolio at all.

The sample and draft books never mix with real uploads, and a real upload always switches back to
the real book.

## Other brokers
Imports follow Zerodha's columns today. A file from another platform may still work if it has
similar columns:
- holdings: ISIN, Quantity, Average price;
- tradebook: Trade date, Trade type, Quantity, Price.

If it doesn't, use the draft book.
