# SVG — -background must come before reading the file
magick -background transparent "$1" -define icon:auto-resize=256,64,48,32,16 favicon.ico   