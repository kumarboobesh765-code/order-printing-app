declare module "*.css";

// @shopify/polaris-types does not yet include s-app-nav, and its
// s-link type lacks the rel attribute App Bridge uses for the home
// route (rel="home").
declare namespace React {
  namespace JSX {
    interface IntrinsicElements {
      "s-app-nav": React.DetailedHTMLProps<
        React.HTMLAttributes<HTMLElement>,
        HTMLElement
      >;
      "s-link": React.DetailedHTMLProps<
        React.AnchorHTMLAttributes<HTMLElement>,
        HTMLElement
      >;
    }
  }
}
