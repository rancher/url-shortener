FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:a84242e747fbb5aaaa0180c273b6f7130ca34b3300082192ef58eea96089eb3c

WORKDIR /src

COPY --chown=65532:65532 index.js /src/index.js

EXPOSE 8080

USER 65532:65532

CMD ["/src/index.js"]
