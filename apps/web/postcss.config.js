export default {
  plugins: {
    tailwindcss: {},
    // remove:false keeps hand-written prefixes such as -webkit-backdrop-filter,
    // which the spec requires alongside backdrop-filter for older WebViews.
    autoprefixer: { remove: false },
  },
};
