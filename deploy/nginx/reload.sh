#!/bin/sh
set -eu
(while sleep 21600; do nginx -t && nginx -s reload; done) &
exec nginx -g 'daemon off;'
