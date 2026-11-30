// `@flop-labs/sdk` ships its browser bundle (`exports["./browser"]`) without its own declarations; it is the same API.
declare module '@flop-labs/sdk/browser' {
  export * from '@flop-labs/sdk';
}
