module.exports = ({ config }) => {
  if (process.env.OWND_WEB_PREVIEW !== "1") return config

  const plugins = config.plugins ?? []
  return {
    ...config,
    plugins: plugins.filter((plugin) => {
      const name = Array.isArray(plugin) ? plugin[0] : plugin
      return name !== "react-native-nitro-google-signin"
    }),
  }
}
